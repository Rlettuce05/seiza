import type {
  D1Database,
  D1PreparedStatement,
  D1Result,
  Fetcher,
  Queue,
} from "@cloudflare/workers-types";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it } from "vitest";
import constellationsRaw from "../public/data/constellations.v1.json";
import existingIllustrationsRaw from "../public/data/existing-illustrations.v1.json";
import starsRaw from "../public/data/stars.v1.json";
import { generateBase64Url128, generateBase64Url256 } from "../src/shared/ids";
import { bytesToBase64, encodeCleanPng } from "../src/shared/png-encoder";
import { computeAnchor, computeCanisArcAnchor, raDecToVec3 } from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  CANIS_MINOR_MOTIF,
  CANIS_MINOR_NAME,
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ExistingConstellationDef,
  type ExistingIllustrationEntry,
  type StarID,
  type StarRecord,
  type Vec3,
} from "../src/shared/types";
import { handleDailyCleanup } from "../worker/cron";
import type { GenerationQueueMessage, WorkerEnv } from "../worker/env";
import {
  handleDeleteShare,
  handleGetShare,
  handleGetShareHtml,
  handleGetSharePreview,
  handlePostReport,
  handlePostShare,
} from "../worker/share-handlers";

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
        // ignore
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

async function createSampleOgpPng(): Promise<{ bytes: Uint8Array; b64: string }> {
  const pixels = new Uint8Array(800 * 420);
  pixels[10] = 1;
  const bytes = await encodeCleanPng({
    width: 800,
    height: 420,
    colorType: 3,
    pixels,
    paletteRgb: new Uint8Array([8, 15, 32, 232, 216, 168]),
  });
  return { bytes, b64: bytesToBase64(bytes) };
}

const starVecMap = (() => {
  const m = new Map<StarID, Vec3>();
  for (const s of starsRaw as StarRecord[]) {
    m.set(s.id, raDecToVec3(s.ra, s.dec));
  }
  return m;
})();

function makeGeneratedConstellation(name = "夜風の帆船座", motif = "星海を渡る帆船") {
  const edges: [StarID, StarID][] = [
    ["hip:27989", "hip:32349"],
    ["hip:32349", "hip:37279"],
  ];
  const anchor = computeAnchor(edges, starVecMap);
  return {
    name,
    motif,
    type: "generated" as const,
    stars: ["hip:27989", "hip:32349", "hip:37279"] as StarID[],
    edges,
    illustration: CANIS_MINOR_ILLUSTRATION,
    anchor,
    parent_share_id: null,
    catalog_version: CATALOG_VERSION,
    schema_version: SCHEMA_VERSION,
  };
}

function makeEnv(d1: SqliteD1Adapter): WorkerEnv {
  return {
    DB: d1 as unknown as D1Database,
    GENERATION_QUEUE: {
      async send() {
        return { messageId: "m" };
      },
      async sendBatch() {
        return { messageIds: [] };
      },
    } as unknown as Queue<GenerationQueueMessage>,
    ASSETS: {
      async fetch(input: RequestInfo | URL) {
        const target = new URL(input instanceof Request ? input.url : String(input));
        if (target.pathname === "/index.html") {
          return new Response(null, { status: 307, headers: { Location: "/" } });
        }
        return new Response(
          "<!doctype html><html><head><title>星むすび</title><script type=\"module\" src=\"/assets/app.js\"></script></head><body><div id=\"app\"></div></body></html>",
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      },
    } as unknown as Fetcher,
    HMAC_SECRET: "test-hmac-secret-1234",
    LOCAL_MOCK_TURNSTILE: "true",
  };
}

describe("Worker Share API, OGP SSR, Revocation, Expiry & Reports (SHARE-01, SHARE-02)", () => {
  const NOW = Math.floor(Date.UTC(2026, 11, 6, 12, 0, 0) / 1000); // 2026-12-06T12:00:00Z

  it("handles POST /api/shares (201, idempotent 200, 401, 409) and validates existing/canis_minor consistency", async () => {
    const d1 = new SqliteD1Adapter();
    const env = makeEnv(d1);
    const { b64 } = await createSampleOgpPng();

    const shareId = generateBase64Url128();
    const delTok = generateBase64Url256();
    const idemp = generateBase64Url128();
    const clientId = generateBase64Url128();
    const constellation = makeGeneratedConstellation();

    const makeReq = (tok = delTok, tToken = "MOCK_OK", c = constellation, sId = shareId) =>
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tok}`,
          "Idempotency-Key": idemp,
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: sId,
          client_id: clientId,
          turnstile_token: tToken,
          constellation: c,
          preview_png_base64: b64,
        }),
      });

    const r1 = await handlePostShare(makeReq(), env, NOW);
    expect(r1.status).toBe(201);
    const d1Resp = (await r1.json()) as { share_id: string; share_url: string; expires_in_days: number };
    expect(d1Resp.share_id).toBe(shareId);
    expect(d1Resp.share_url).toBe(`https://hoshimusubi.example/s/${shareId}`);
    expect(d1Resp.expires_in_days).toBe(180);

    // Idempotent retry succeeds with 200 without re-consuming Turnstile
    const r2 = await handlePostShare(makeReq(delTok, "MOCK_FAIL"), env, NOW + 5);
    expect(r2.status).toBe(200);

    // Wrong delete token -> 401
    expect((await handlePostShare(makeReq(generateBase64Url256()), env, NOW)).status).toBe(401);

    // Different payload with same idempotency key -> 409
    expect(
      (await handlePostShare(makeReq(delTok, "MOCK_OK", makeGeneratedConstellation("別の座")), env, NOW))
        .status
    ).toBe(409);

    // Tampered 1-edge constellation claiming non-Canis Minor -> 400
    const badCmi = {
      ...constellation,
      name: "偽の座",
      type: "generated",
      stars: ["hip:27989", "hip:32349"],
      edges: [["hip:27989", "hip:32349"]],
    };
    const rBadCmi = await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${generateBase64Url256()}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: generateBase64Url128(),
          client_id: clientId,
          turnstile_token: "MOCK_OK",
          constellation: badCmi,
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );
    expect(rBadCmi.status).toBe(400);

    // Valid Canis Minor 1-edge constellation -> 201
    const cmiEdge: [StarID, StarID] = ["hip:27989", "hip:32349"];
    const validCmi = {
      name: CANIS_MINOR_NAME,
      motif: CANIS_MINOR_MOTIF,
      type: "canis_minor",
      stars: [...cmiEdge],
      edges: [cmiEdge],
      illustration: CANIS_MINOR_ILLUSTRATION,
      anchor: computeCanisArcAnchor(cmiEdge, starVecMap),
      parent_share_id: null,
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };
    const rGoodCmi = await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${generateBase64Url256()}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: generateBase64Url128(),
          client_id: clientId,
          turnstile_token: "MOCK_OK",
          constellation: validCmi,
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );
    expect(rGoodCmi.status).toBe(201);

    // Valid existing constellation (Orion) -> 201
    const oriDef = (constellationsRaw as ExistingConstellationDef[]).find((c) => c.abbr === "Ori")!;
    const oriIllus = (existingIllustrationsRaw as ExistingIllustrationEntry[]).find(
      (e) => e.key === "Ori"
    )!;
    const rOri = await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${generateBase64Url256()}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: generateBase64Url128(),
          client_id: clientId,
          turnstile_token: "MOCK_OK",
          constellation: {
            name: oriDef.name,
            motif: oriDef.motif,
            type: "existing",
            stars: oriDef.stars,
            edges: oriDef.edges,
            illustration: oriIllus.illustration,
            anchor: oriIllus.anchor,
            parent_share_id: null,
            catalog_version: CATALOG_VERSION,
            schema_version: SCHEMA_VERSION,
          },
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );
    expect(rOri.status).toBe(201);
  });

  it("GET /api/shares/:id omits internal columns, skips crawler date update, and expires after 180 calendar days", async () => {
    const d1 = new SqliteD1Adapter();
    const env = makeEnv(d1);
    const { b64 } = await createSampleOgpPng();
    const shareId = generateBase64Url128();
    const delTok = generateBase64Url256();

    await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${delTok}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: shareId,
          client_id: generateBase64Url128(),
          turnstile_token: "MOCK_OK",
          constellation: makeGeneratedConstellation(),
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );

    // Next day crawler request does NOT update last_accessed_date
    const day2 = NOW + 86400;
    const crawlerRes = await handleGetShare(
      shareId,
      new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
        headers: { "User-Agent": "Twitterbot/1.0" },
      }),
      env,
      day2
    );
    expect(crawlerRes.status).toBe(200);
    const pubJson = (await crawlerRes.json()) as Record<string, unknown>;
    expect(pubJson.delete_token_hash).toBeUndefined();
    expect(pubJson.idempotency_key).toBeUndefined();
    expect(pubJson.last_accessed_date).toBeUndefined();
    expect(pubJson.share_id).toBe(shareId);

    const rowAfterCrawler = d1.db
      .prepare("SELECT last_accessed_date FROM shares WHERE share_id = ?")
      .get(shareId) as { last_accessed_date: string };
    expect(rowAfterCrawler.last_accessed_date).toBe("2026-12-06");

    // Normal browser request on day2 updates last_accessed_date to 2026-12-07
    await handleGetShare(
      shareId,
      new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
        headers: { "User-Agent": "Mozilla/5.0" },
      }),
      env,
      day2
    );
    const rowAfterUser = d1.db
      .prepare("SELECT last_accessed_date FROM shares WHERE share_id = ?")
      .get(shareId) as { last_accessed_date: string };
    expect(rowAfterUser.last_accessed_date).toBe("2026-12-07");

    // 179 days later: still readable
    expect(
      (
        await handleGetShare(
          shareId,
          new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
            headers: { "User-Agent": "Twitterbot/1.0" },
          }),
          env,
          day2 + 179 * 86400
        )
      ).status
    ).toBe(200);

    // 180 days later: expired -> 410 even before cron runs!
    expect(
      (
        await handleGetShare(
          shareId,
          new Request(`https://hoshimusubi.example/api/shares/${shareId}`),
          env,
          day2 + 180 * 86400
        )
      ).status
    ).toBe(410);
  });

  it("renders OGP HTML with XSS escaping, CSP, preview PNG, and enforces SHARE-01 revocation & 500 capacity", async () => {
    const d1 = new SqliteD1Adapter();
    const env = makeEnv(d1);
    const { bytes: pngBytes, b64 } = await createSampleOgpPng();
    const shareId = generateBase64Url128();
    const delTok = generateBase64Url256();
    const idemp = generateBase64Url128();

    const xssConstellation = makeGeneratedConstellation(
      `"><script>alert(1)</script>座`,
      `"><img src=x onerror=alert(1)>`
    );

    await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${delTok}`,
          "Idempotency-Key": idemp,
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: shareId,
          client_id: generateBase64Url128(),
          turnstile_token: "MOCK_OK",
          constellation: xssConstellation,
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );

    // OGP HTML check
    const htmlRes = await handleGetShareHtml(
      shareId,
      new Request(`https://hoshimusubi.example/s/${shareId}`),
      env,
      NOW
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("Cache-Control")).toBe("no-store");
    expect(htmlRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(htmlRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(htmlRes.headers.get("Content-Security-Policy")).toContain("object-src 'none'");
    const htmlText = await htmlRes.text();
    expect(htmlText).not.toContain("<script>alert(1)</script>");
    expect(htmlText).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;座");
    expect(htmlText).toContain(`https://hoshimusubi.example/api/shares/${shareId}/preview.png`);
    expect(htmlText).toContain(`twitter:card`);
    expect(htmlText).toContain('src="/assets/app.js"');

    const unavailableHtml = await handleGetShareHtml(
      shareId,
      new Request(`https://hoshimusubi.example/s/${shareId}`),
      { ...env, ASSETS: undefined },
      NOW
    );
    expect(unavailableHtml.status).toBe(503);

    // Preview PNG check
    const pngRes = await handleGetSharePreview(shareId, env, NOW);
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("Content-Type")).toBe("image/png");
    expect(pngRes.headers.get("Cache-Control")).toBe("no-store");
    const returnedBytes = new Uint8Array(await pngRes.arrayBuffer());
    expect(returnedBytes).toEqual(pngBytes);

    // Wrong secret DELETE -> 401
    expect(
      (
        await handleDeleteShare(
          shareId,
          new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${generateBase64Url256()}` },
          }),
          env,
          NOW
        )
      ).status
    ).toBe(401);

    // Valid DELETE -> 200, CASCADE deletes preview, blocks resurrection
    const delRes = await handleDeleteShare(
      shareId,
      new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${delTok}` },
      }),
      env,
      NOW
    );
    expect(delRes.status).toBe(200);

    // Idempotent DELETE retry -> 200
    expect(
      (
        await handleDeleteShare(
          shareId,
          new Request(`https://hoshimusubi.example/api/shares/${shareId}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${delTok}` },
          }),
          env,
          NOW
        )
      ).status
    ).toBe(200);

    expect((await handleGetSharePreview(shareId, env, NOW)).status).toBe(410);
    expect(
      (
        await handleGetShareHtml(
          shareId,
          new Request(`https://hoshimusubi.example/s/${shareId}`),
          env,
          NOW
        )
      ).status
    ).toBe(410);

    // Re-POST with same share_id or idempotency_key -> 410 REVOKED
    const repostRes = await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${delTok}`,
          "Idempotency-Key": idemp,
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: shareId,
          client_id: generateBase64Url128(),
          turnstile_token: "MOCK_OK",
          constellation: xssConstellation,
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );
    expect(repostRes.status).toBe(410);

    // Physical 500-row capacity trigger (including expired rows before cron runs)
    const stmt = d1.db.prepare(
      `INSERT INTO shares (share_id, idempotency_key, delete_token_hash, request_hash, payload_json, published_at, last_accessed_date)
       VALUES (?, ?, 'h', 'r', '{}', ?, '2020-01-01')`
    );
    for (let i = 0; i < 500; i++) {
      stmt.run(`s_${i}`, `k_${i}`, NOW - 86400 * 365);
    }
    const overCapRes = await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${generateBase64Url256()}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.5",
        },
        body: JSON.stringify({
          share_id: generateBase64Url128(),
          client_id: generateBase64Url128(),
          turnstile_token: "MOCK_OK",
          constellation: makeGeneratedConstellation(),
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );
    expect(overCapRes.status).toBe(429);
    const overCapJson = (await overCapRes.json()) as { error: { code: string } };
    expect(overCapJson.error.code).toBe("SHARE_CAPACITY");
  });

  it("handles POST /api/shares/:id/report and daily cron 180-day share expiration cleanup", async () => {
    const d1 = new SqliteD1Adapter();
    const env = makeEnv(d1);
    const { b64 } = await createSampleOgpPng();
    const shareId = generateBase64Url128();
    const clientId = generateBase64Url128();

    await handlePostShare(
      new Request("https://hoshimusubi.example/api/shares", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${generateBase64Url256()}`,
          "Idempotency-Key": generateBase64Url128(),
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: JSON.stringify({
          share_id: shareId,
          client_id: clientId,
          turnstile_token: "MOCK_OK",
          constellation: makeGeneratedConstellation(),
          preview_png_base64: b64,
        }),
      }),
      env,
      NOW
    );

    // Invalid reason -> 400
    expect(
      (
        await handlePostReport(
          shareId,
          new Request(`https://hoshimusubi.example/api/shares/${shareId}/report`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
            body: JSON.stringify({ client_id: clientId, turnstile_token: "MOCK_OK", reason: "BAD" }),
          }),
          env,
          NOW
        )
      ).status
    ).toBe(400);

    // 3 valid reports succeed, 4th exceeds client daily limit -> 429
    for (let i = 0; i < 4; i++) {
      const r = await handlePostReport(
        shareId,
        new Request(`https://hoshimusubi.example/api/shares/${shareId}/report`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "203.0.113.9" },
          body: JSON.stringify({ client_id: clientId, turnstile_token: "MOCK_OK", reason: "SPAM" }),
        }),
        env,
        NOW
      );
      expect(r.status).toBe(i < 3 ? 201 : 429);
    }

    // Run daily cleanup 180 days later -> share moves to revoked_shares and preview is CASCADE deleted
    await handleDailyCleanup(env, NOW + 180 * 86400);
    const remainingShares = d1.db.prepare("SELECT count(*) AS c FROM shares").get() as { c: number };
    const remainingPreviews = d1.db
      .prepare("SELECT count(*) AS c FROM share_previews")
      .get() as { c: number };
    const revoked = d1.db
      .prepare("SELECT share_id FROM revoked_shares WHERE share_id = ?")
      .get(shareId) as { share_id: string } | undefined;
    expect(remainingShares.c).toBe(0);
    expect(remainingPreviews.c).toBe(0);
    expect(revoked?.share_id).toBe(shareId);
  });
});
