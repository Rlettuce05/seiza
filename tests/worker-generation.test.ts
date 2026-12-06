import type {
  Ai,
  D1Database,
  D1PreparedStatement,
  D1Result,
  Message,
  MessageBatch,
  Queue,
} from "@cloudflare/workers-types";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { generateBase64Url128, generateBase64Url256 } from "../src/shared/ids";
import { bytesToBase64, encodeCleanPng } from "../src/shared/png-encoder";
import type { GenerationQueueMessage, WorkerEnv } from "../worker/env";
import {
  handleDeleteGeneration,
  handleGenerationQueueBatch,
  handleGetGeneration,
  handlePostGeneration,
} from "../worker/generation-handlers";

const MIGRATION_SQL = readFileSync(join(process.cwd(), "migrations", "0001_initial.sql"), "utf-8");

class SqliteD1Adapter {
  readonly db: DatabaseSync;

  constructor() {
    this.db = new DatabaseSync(":memory:");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(MIGRATION_SQL);
  }

  prepare(query: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.db, query, []) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        results.push(await (stmt as unknown as SqlitePreparedStatement).runInternal<T>());
      }
      this.db.exec("COMMIT");
      return results;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }
}

class SqlitePreparedStatement {
  constructor(
    private readonly db: DatabaseSync,
    private readonly sql: string,
    private readonly params: SQLInputValue[]
  ) {}

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(
      this.db,
      this.sql,
      values.map((v) => (v === undefined ? null : (v as SQLInputValue)))
    ) as unknown as D1PreparedStatement;
  }

  async first<T = unknown>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.params) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (colName !== undefined) return (row[colName] as T) ?? null;
    return row as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.runInternal<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.params) as T[];
    return {
      results: rows,
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: rows.length,
        rows_written: 0,
        last_row_id: 0,
        changed_db: false,
        changes: 0,
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const stmt = this.db.prepare(this.sql);
    return stmt.all(...this.params).map((r) => Object.values(r as Record<string, unknown>)) as T[];
  }

  async runInternal<T = unknown>(): Promise<D1Result<T>> {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...this.params);
    return {
      results: [] as T[],
      success: true,
      meta: {
        duration: 0,
        size_after: 0,
        rows_read: 0,
        rows_written: Number(res.changes),
        last_row_id: Number(res.lastInsertRowid),
        changed_db: Number(res.changes) > 0,
        changes: Number(res.changes),
      },
    };
  }
}

async function createSamplePngB64(): Promise<string> {
  const pixels = new Uint8Array(512 * 512);
  pixels[10] = 1;
  const bytes = await encodeCleanPng({
    width: 512,
    height: 512,
    colorType: 3,
    pixels,
    paletteRgb: new Uint8Array([0, 0, 0, 255, 255, 255]),
  });
  return bytesToBase64(bytes);
}

function makeQueueMock(sent: GenerationQueueMessage[], shouldFail = false): Queue<GenerationQueueMessage> {
  return {
    async send(msg: GenerationQueueMessage) {
      if (shouldFail) throw new Error("Queue send failed");
      sent.push(msg);
      return { messageId: `mock-${sent.length}` };
    },
    async sendBatch() {
      return { messageIds: [] };
    },
  } as unknown as Queue<GenerationQueueMessage>;
}

function makeQueueBatch(jobIds: string[]): {
  batch: MessageBatch<GenerationQueueMessage>;
  acked: string[];
} {
  const acked: string[] = [];
  const messages: Message<GenerationQueueMessage>[] = jobIds.map((jobId, idx) => ({
    id: `m-${idx}`,
    timestamp: new Date(),
    body: { job_id: jobId },
    attempts: 1,
    ack: () => {
      acked.push(jobId);
    },
    retry: () => {
      // unused
    },
  }));
  return {
    batch: {
      queue: "hoshimusubi-generation",
      messages,
      metadata: {},
      ackAll: () => {
        for (const id of jobIds) acked.push(id);
      },
      retryAll: () => {
        // unused
      },
    } as unknown as MessageBatch<GenerationQueueMessage>,
    acked,
  };
}

function makePostRequest(
  opts: {
    jobId: string;
    jobToken: string;
    idempotencyKey: string;
    clientId: string;
    pngB64: string;
    ip?: string;
    turnstileToken?: string;
    retryContext?: { name: string; motif: string };
  }
): Request {
  const body: Record<string, unknown> = {
    job_id: opts.jobId,
    client_id: opts.clientId,
    turnstile_token: opts.turnstileToken ?? "MOCK_OK",
    image_png_base64: opts.pngB64,
    graph: {
      total_stars: 3,
      total_edges: 2,
      stars: [
        { id: "s001", x: 0.2, y: 0.4 },
        { id: "s002", x: 0.5, y: 0.7 },
        { id: "s003", x: 0.8, y: 0.3 },
      ],
      edges: [
        ["s001", "s002"],
        ["s002", "s003"],
      ],
    },
  };
  if (opts.retryContext) {
    body.retry_context = opts.retryContext;
  }
  return new Request("https://example.test/api/generations", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${opts.jobToken}`,
      "Idempotency-Key": opts.idempotencyKey,
      "CF-Connecting-IP": opts.ip ?? "203.0.113.10",
    },
    body: JSON.stringify(body),
  });
}

describe("Worker Generation API, D1 Transactions & Queue (DB-01..04, AI-03, API-01..02, FREE-01)", () => {
  const FIXED_NOW = Math.floor(Date.UTC(2026, 11, 6, 12, 0, 0) / 1000); // 2026-12-06T12:00:00Z

  it("DB-01: allows at most 1 of 20 concurrent POSTs into the final daily quota slot with no over-reservation", async () => {
    const d1 = new SqliteD1Adapter();
    // Pre-seed 39/40 daily quota used
    d1.db
      .prepare("INSERT INTO daily_quota (utc_date, reserved_count, reserved_neurons) VALUES (?, 39, 7800)")
      .run("2026-12-06");

    const sent: GenerationQueueMessage[] = [];
    const env: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_AI: "true",
      LOCAL_MOCK_TURNSTILE: "true",
    };

    const pngB64 = await createSamplePngB64();
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, idx) =>
        handlePostGeneration(
          makePostRequest({
            jobId: generateBase64Url128(),
            jobToken: generateBase64Url256(),
            idempotencyKey: generateBase64Url128(),
            clientId: generateBase64Url128(),
            pngB64,
            ip: `203.0.113.${idx + 1}`,
          }),
          env,
          FIXED_NOW
        )
      )
    );

    const okCount = responses.filter((r) => r.status === 202).length;
    const quotaCount = responses.filter((r) => r.status === 429).length;
    expect(okCount).toBe(1);
    expect(quotaCount).toBe(19);
    expect(sent).toHaveLength(1);

    const quotaRow = d1.db
      .prepare("SELECT reserved_count, reserved_neurons FROM daily_quota WHERE utc_date = ?")
      .get("2026-12-06") as { reserved_count: number; reserved_neurons: number };
    expect(quotaRow.reserved_count).toBe(40);
    expect(quotaRow.reserved_neurons).toBe(8000);
  });

  it("DB-01b: enforces max 5 active jobs trigger (1 running + 4 queued -> 6th returns 429 BUSY)", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    const env: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_AI: "true",
      LOCAL_MOCK_TURNSTILE: "true",
    };
    const pngB64 = await createSamplePngB64();

    for (let i = 0; i < 5; i++) {
      const r = await handlePostGeneration(
        makePostRequest({
          jobId: generateBase64Url128(),
          jobToken: generateBase64Url256(),
          idempotencyKey: generateBase64Url128(),
          clientId: generateBase64Url128(),
          pngB64,
          ip: `198.51.100.${i + 1}`,
        }),
        env,
        FIXED_NOW
      );
      expect(r.status).toBe(202);
    }

    const r6 = await handlePostGeneration(
      makePostRequest({
        jobId: generateBase64Url128(),
        jobToken: generateBase64Url256(),
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
        ip: "198.51.100.99",
      }),
      env,
      FIXED_NOW
    );
    expect(r6.status).toBe(429);
    const err6 = (await r6.json()) as { error: { code: string } };
    expect(err6.error.code).toBe("BUSY");

    const quotaRow = d1.db
      .prepare("SELECT reserved_count FROM daily_quota WHERE utc_date = ?")
      .get("2026-12-06") as { reserved_count: number };
    expect(quotaRow.reserved_count).toBe(5);
  });

  it("DB-02 & API-02: idempotent resend succeeds without Turnstile, wrong secret returns 401, mismatched payload returns 409", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    const env: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_AI: "true",
      LOCAL_MOCK_TURNSTILE: "true",
    };
    const pngB64 = await createSamplePngB64();
    const jobId = generateBase64Url128();
    const jobToken = generateBase64Url256();
    const idemp = generateBase64Url128();
    const clientId = generateBase64Url128();

    const r1 = await handlePostGeneration(
      makePostRequest({ jobId, jobToken, idempotencyKey: idemp, clientId, pngB64 }),
      env,
      FIXED_NOW
    );
    expect(r1.status).toBe(202);

    // Resend with MOCK_FAIL turnstile (simulating already-spent token) -> still 202 without consuming quota!
    const rResend = await handlePostGeneration(
      makePostRequest({
        jobId,
        jobToken,
        idempotencyKey: idemp,
        clientId,
        pngB64,
        turnstileToken: "MOCK_FAIL",
      }),
      env,
      FIXED_NOW
    );
    expect(rResend.status).toBe(202);

    // Wrong Bearer token -> 401
    const rBadAuth = await handlePostGeneration(
      makePostRequest({
        jobId,
        jobToken: generateBase64Url256(),
        idempotencyKey: idemp,
        clientId,
        pngB64,
      }),
      env,
      FIXED_NOW
    );
    expect(rBadAuth.status).toBe(401);

    // Same idempotency key with different jobId -> 409
    const rConflict = await handlePostGeneration(
      makePostRequest({
        jobId: generateBase64Url128(),
        jobToken,
        idempotencyKey: idemp,
        clientId,
        pngB64,
      }),
      env,
      FIXED_NOW
    );
    expect(rConflict.status).toBe(409);

    const quotaRow = d1.db
      .prepare("SELECT reserved_count FROM daily_quota WHERE utc_date = ?")
      .get("2026-12-06") as { reserved_count: number };
    expect(quotaRow.reserved_count).toBe(1);
  });

  it("DB-03: handles duplicate Queue delivery (max 1 inference) and enqueue failure recovery", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    let aiCallCount = 0;
    const mockAi = {
      async run() {
        aiCallCount++;
        return {
          response: JSON.stringify({
            name: "テスト星雲座",
            motif: "試験用の星雲",
            illustration: {
              format: "vector-path-v1",
              paths: [{ commands: [["M", 100, 100], ["L", 250, 250]] }],
            },
          }),
        };
      },
    } as unknown as Ai;

    const envFailQueue: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent, true),
      AI: mockAi,
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_TURNSTILE: "true",
    };

    const pngB64 = await createSamplePngB64();
    const jobId = generateBase64Url128();
    const jobToken = generateBase64Url256();
    const idemp = generateBase64Url128();
    const clientId = generateBase64Url128();

    // First POST: DB commits QUEUED, enqueue fails -> 503 QUEUE_FAILED
    const rFailQ = await handlePostGeneration(
      makePostRequest({ jobId, jobToken, idempotencyKey: idemp, clientId, pngB64 }),
      envFailQueue,
      FIXED_NOW
    );
    expect(rFailQ.status).toBe(503);

    // Retry same POST when queue is healthy -> 202 and enqueues without extra reservation
    const envOk: WorkerEnv = { ...envFailQueue, GENERATION_QUEUE: makeQueueMock(sent, false) };
    const rOk = await handlePostGeneration(
      makePostRequest({ jobId, jobToken, idempotencyKey: idemp, clientId, pngB64 }),
      envOk,
      FIXED_NOW
    );
    expect(rOk.status).toBe(202);
    expect(sent).toHaveLength(1);

    // Duplicate delivery of same job_id in Queue -> AI runs only ONCE
    const { batch, acked } = makeQueueBatch([jobId, jobId]);
    await handleGenerationQueueBatch(batch, envOk, () => FIXED_NOW + 2);
    expect(acked).toEqual([jobId, jobId]);
    expect(aiCallCount).toBe(1);

    const getRes = await handleGetGeneration(
      jobId,
      new Request(`https://example.test/api/generations/${jobId}`, {
        headers: { Authorization: `Bearer ${jobToken}` },
      }),
      envOk,
      FIXED_NOW + 3
    );
    expect(getRes.status).toBe(200);
    const getData = (await getRes.json()) as { status: string; result: { name: string } | null };
    expect(getData.status).toBe("COMPLETED");
    expect(getData.result?.name).toBe("テスト星雲座");
  });

  it("DB-04: cancel/complete immutability, 5-min expiry 410, and UTC 23:55 cutoff", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    const env: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_AI: "true",
      LOCAL_MOCK_TURNSTILE: "true",
    };
    const pngB64 = await createSamplePngB64();

    // 1. Cancel before queue runs -> queue does not overwrite CANCELLED
    const job1 = generateBase64Url128();
    const tok1 = generateBase64Url256();
    await handlePostGeneration(
      makePostRequest({
        jobId: job1,
        jobToken: tok1,
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
      }),
      env,
      FIXED_NOW
    );
    const delRes = await handleDeleteGeneration(
      job1,
      new Request(`https://example.test/api/generations/${job1}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      FIXED_NOW + 10
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { status: string }).status).toBe("CANCELLED");

    const { batch } = makeQueueBatch([job1]);
    await handleGenerationQueueBatch(batch, env, () => FIXED_NOW + 20);
    const getAfter = await handleGetGeneration(
      job1,
      new Request(`https://example.test/api/generations/${job1}`, {
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      FIXED_NOW + 25
    );
    expect(((await getAfter.json()) as { status: string }).status).toBe("CANCELLED");

    // 2. 5-minute expiry returns 410
    const getExpired = await handleGetGeneration(
      job1,
      new Request(`https://example.test/api/generations/${job1}`, {
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      FIXED_NOW + 300
    );
    expect(getExpired.status).toBe(410);

    // 3. UTC 23:55 cutoff rejects new POST with 429 QUOTA_EXHAUSTED
    const cutoffNow = Math.floor(Date.UTC(2026, 11, 6, 23, 56, 0) / 1000);
    const rCutoff = await handlePostGeneration(
      makePostRequest({
        jobId: generateBase64Url128(),
        jobToken: generateBase64Url256(),
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
      }),
      env,
      cutoffNow
    );
    expect(rCutoff.status).toBe(429);
  });

  it("AI-03: returns partial on invalid illustration and fixes name/motif on retry", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    let attempt = 0;
    const mockAi = {
      async run() {
        attempt++;
        if (attempt === 1) {
          // Valid name & motif, invalid C command in illustration
          return {
            response: JSON.stringify({
              name: "月夜の鯨座",
              motif: "月明かりの下を泳ぐ鯨",
              illustration: {
                format: "vector-path-v1",
                paths: [{ commands: [["M", 10, 10], ["C", 20, 20, 30, 30, 40, 40]] }],
              },
            }),
          };
        }
        // Retry tries to change name, server must keep retry_context name & motif
        return {
          response: JSON.stringify({
            name: "別の名前座",
            motif: "別のモチーフ",
            illustration: {
              format: "vector-path-v1",
              paths: [{ commands: [["M", 100, 200], ["Q", 250, 120, 400, 220]] }],
            },
          }),
        };
      },
    } as unknown as Ai;

    const env: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      AI: mockAi,
      HMAC_SECRET: "test-hmac-secret-1234",
      LOCAL_MOCK_TURNSTILE: "true",
    };
    const pngB64 = await createSamplePngB64();

    // First job fails validation -> returns partial
    const job1 = generateBase64Url128();
    const tok1 = generateBase64Url256();
    await handlePostGeneration(
      makePostRequest({
        jobId: job1,
        jobToken: tok1,
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
      }),
      env,
      FIXED_NOW
    );
    await handleGenerationQueueBatch(makeQueueBatch([job1]).batch, env, () => FIXED_NOW + 1);
    const get1 = await handleGetGeneration(
      job1,
      new Request(`https://example.test/api/generations/${job1}`, {
        headers: { Authorization: `Bearer ${tok1}` },
      }),
      env,
      FIXED_NOW + 2
    );
    const d1Resp = (await get1.json()) as {
      status: string;
      error_code: string;
      partial: { name: string; motif: string } | null;
    };
    expect(d1Resp.status).toBe("ERROR");
    expect(d1Resp.error_code).toBe("INVALID_OUTPUT");
    expect(d1Resp.partial).toEqual({ name: "月夜の鯨座", motif: "月明かりの下を泳ぐ鯨" });

    // Retry with partial context -> preserves name & motif and consumes 1 more quota (total 2)
    const job2 = generateBase64Url128();
    const tok2 = generateBase64Url256();
    await handlePostGeneration(
      makePostRequest({
        jobId: job2,
        jobToken: tok2,
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
        retryContext: d1Resp.partial!,
      }),
      env,
      FIXED_NOW + 3
    );
    await handleGenerationQueueBatch(makeQueueBatch([job2]).batch, env, () => FIXED_NOW + 4);
    const get2 = await handleGetGeneration(
      job2,
      new Request(`https://example.test/api/generations/${job2}`, {
        headers: { Authorization: `Bearer ${tok2}` },
      }),
      env,
      FIXED_NOW + 5
    );
    const d2Resp = (await get2.json()) as {
      status: string;
      result: { name: string; motif: string } | null;
    };
    expect(d2Resp.status).toBe("COMPLETED");
    expect(d2Resp.result?.name).toBe("月夜の鯨座");
    expect(d2Resp.result?.motif).toBe("月明かりの下を泳ぐ鯨");
  });

  it("API-01 & FREE-01: enforces 208 KiB body limit, rejects compressed body, and fails closed when secrets/AI are missing", async () => {
    const d1 = new SqliteD1Adapter();
    const sent: GenerationQueueMessage[] = [];
    const envNoSecret: WorkerEnv = {
      DB: d1 as unknown as D1Database,
      GENERATION_QUEUE: makeQueueMock(sent),
      LOCAL_MOCK_TURNSTILE: "true",
    };
    const pngB64 = await createSamplePngB64();

    // Missing HMAC_SECRET -> 503 fail closed
    const r503 = await handlePostGeneration(
      makePostRequest({
        jobId: generateBase64Url128(),
        jobToken: generateBase64Url256(),
        idempotencyKey: generateBase64Url128(),
        clientId: generateBase64Url128(),
        pngB64,
      }),
      envNoSecret,
      FIXED_NOW
    );
    expect(r503.status).toBe(503);

    // Oversized body > 208 KiB -> 413
    const hugeReq = new Request("https://example.test/api/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${generateBase64Url256()}`,
        "Idempotency-Key": generateBase64Url128(),
      },
      body: "a".repeat(209 * 1024),
    });
    const r413 = await handlePostGeneration(hugeReq, envNoSecret, FIXED_NOW);
    expect(r413.status).toBe(413);

    // Compressed body -> 415
    const gzReq = new Request("https://example.test/api/generations", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        Authorization: `Bearer ${generateBase64Url256()}`,
        "Idempotency-Key": generateBase64Url128(),
      },
      body: "{}",
    });
    const r415 = await handlePostGeneration(gzReq, envNoSecret, FIXED_NOW);
    expect(r415.status).toBe(415);
  });
});
