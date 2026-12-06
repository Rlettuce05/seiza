import type { D1Database, MessageBatch } from "@cloudflare/workers-types";
import {
  computeRequestHash,
  hmacSha256Hex,
  parseJsonStrict,
  sha256Hex,
} from "../src/shared/canonical-json";
import {
  validateRetryContext,
  validateStructuredGraphInput,
  type GenerationCreateResponse,
  type GenerationJobResponse,
  type RetryContext,
} from "../src/shared/generation-input";
import { isValidBase64Url128 } from "../src/shared/ids";
import { decodeStrictBase64, validatePngBytes } from "../src/shared/png-validator";
import type { GenerationOutput, JobStatus } from "../src/shared/types";
import { runAiConstellationInference, type StoredJobInputPayload } from "./ai-inference";
import {
  CLIENT_DAILY_GENERATION_LIMIT,
  DAILY_NEURONS_RESERVATION,
  IP_DAILY_GENERATION_LIMIT,
  JOB_TTL_SECONDS,
  MAX_GENERATION_BODY_BYTES,
  MAX_GENERATION_PNG_BYTES,
  getUtcDateAndCutoff,
  type GenerationQueueMessage,
  type WorkerEnv,
} from "./env";
import {
  extractBearerToken256,
  extractIdempotencyKey128,
  getTrustedClientIp,
  jsonError,
  jsonResponse,
  readJsonBodyWithLimit,
} from "./http";
import { verifyTurnstileToken } from "./turnstile";

interface JobRow {
  job_id: string;
  job_token_hash: string;
  idempotency_key: string;
  request_hash: string;
  utc_date: string;
  status: JobStatus;
  error_code: string | null;
  input_payload: string;
  result_payload: string | null;
  partial_payload: string | null;
  created_at: number;
  expires_at: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseJsonOrNull<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function formatJobResponse(row: JobRow): GenerationJobResponse {
  return {
    job_id: row.job_id,
    status: row.status,
    error_code: row.error_code,
    result: row.status === "COMPLETED" ? parseJsonOrNull<GenerationOutput>(row.result_payload) : null,
    partial:
      row.status === "ERROR" && row.error_code === "INVALID_OUTPUT"
        ? parseJsonOrNull<RetryContext>(row.partial_payload)
        : null,
    expires_at: row.expires_at,
  };
}

function isTerminal(status: JobStatus): boolean {
  return (
    status === "COMPLETED" ||
    status === "ERROR" ||
    status === "CANCELLED" ||
    status === "EXPIRED"
  );
}

async function expireJobIfNeeded(db: D1Database, row: JobRow, nowSec: number): Promise<JobRow> {
  if (row.expires_at <= nowSec && !isTerminal(row.status)) {
    await db
      .prepare(
        `UPDATE jobs SET status = 'EXPIRED', error_code = 'EXPIRED', input_payload = ''
         WHERE job_id = ? AND status IN ('QUEUED', 'INTERPRETING')`
      )
      .bind(row.job_id)
      .run();
    const refreshed = await db
      .prepare("SELECT * FROM jobs WHERE job_id = ?")
      .bind(row.job_id)
      .first<JobRow>();
    return refreshed ?? { ...row, status: "EXPIRED", error_code: "EXPIRED", input_payload: "" };
  }
  return row;
}

export async function handlePostGeneration(
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  const jobToken = extractBearerToken256(request);
  if (!jobToken) {
    return jsonError(401, "UNAUTHORIZED", "認証トークンが不正です");
  }
  const idempotencyKey = extractIdempotencyKey128(request);
  if (!idempotencyKey) {
    return jsonError(400, "INVALID_INPUT", "Idempotency-Key ヘッダーが不正です");
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_GENERATION_BODY_BYTES);
  if (!bodyRes.ok) {
    return bodyRes.response;
  }

  const parsed = parseJsonStrict(bodyRes.text);
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return jsonError(400, "INVALID_INPUT", "JSON構文が不正です");
  }
  const body = parsed.value;
  for (const k of Object.keys(body)) {
    if (
      k !== "job_id" &&
      k !== "client_id" &&
      k !== "turnstile_token" &&
      k !== "image_png_base64" &&
      k !== "graph" &&
      k !== "retry_context"
    ) {
      return jsonError(400, "INVALID_INPUT", `未知のキーが含まれています: ${k}`);
    }
  }

  if (!isValidBase64Url128(body.job_id) || !isValidBase64Url128(body.client_id)) {
    return jsonError(400, "INVALID_INPUT", "job_id または client_id が不正です");
  }
  const jobId = body.job_id;
  const clientId = body.client_id;

  const pngDecode = decodeStrictBase64(body.image_png_base64, MAX_GENERATION_PNG_BYTES);
  if (!pngDecode.ok) {
    if (pngDecode.reason === "TOO_LARGE") {
      return jsonError(413, "PAYLOAD_TOO_LARGE", "入力画像が 128 KiB 上限を超えています");
    }
    return jsonError(400, "INVALID_INPUT", "入力画像のBase64形式が不正です");
  }
  const pngCheck = validatePngBytes(pngDecode.bytes, [[512, 512]], MAX_GENERATION_PNG_BYTES);
  if (!pngCheck.ok) {
    return jsonError(400, "INVALID_INPUT", `PNG形式が不正です: ${pngCheck.error}`);
  }

  const graphCheck = validateStructuredGraphInput(body.graph);
  if (!graphCheck.ok) {
    return jsonError(400, "INVALID_INPUT", `星座線データが不正です: ${graphCheck.error}`);
  }

  let retryContext: RetryContext | null = null;
  if (body.retry_context !== undefined && body.retry_context !== null) {
    const rcCheck = validateRetryContext(body.retry_context);
    if (!rcCheck.ok) {
      return jsonError(400, "INVALID_INPUT", `retry_context が不正です: ${rcCheck.error}`);
    }
    retryContext = rcCheck.value;
  }

  const jobTokenHash = await sha256Hex(jobToken);
  const requestHash = await computeRequestHash(
    {
      job_id: jobId,
      client_id: clientId,
      graph: graphCheck.value,
      retry_context: retryContext,
    },
    pngDecode.bytes
  );

  // Check existing job by job_id or idempotency_key (idempotent retry does NOT consume Turnstile)
  const checkExisting = async (): Promise<Response | null> => {
    const existing = await env.DB.prepare(
      "SELECT * FROM jobs WHERE job_id = ? OR idempotency_key = ? LIMIT 1"
    )
      .bind(jobId, idempotencyKey)
      .first<JobRow>();
    if (!existing) return null;

    if (existing.job_token_hash !== jobTokenHash) {
      return jsonError(401, "UNAUTHORIZED", "ジョブ認可が一致しません");
    }
    if (
      existing.job_id !== jobId ||
      existing.idempotency_key !== idempotencyKey ||
      existing.request_hash !== requestHash
    ) {
      return jsonError(409, "CONFLICT", "同一IDまたは冪等性キーで異なる内容が送信されました");
    }
    const current = await expireJobIfNeeded(env.DB, existing, nowSec);
    if (current.status === "EXPIRED" || current.expires_at <= nowSec) {
      return jsonError(410, "EXPIRED", "ジョブの有効期限が切れました");
    }
    if (current.status === "QUEUED") {
      try {
        await env.GENERATION_QUEUE.send({ job_id: current.job_id });
      } catch {
        return jsonError(503, "QUEUE_FAILED", "処理キューへの再投入に失敗しました", 5);
      }
    }
    const resp: GenerationCreateResponse = {
      job_id: current.job_id,
      status: current.status,
      expires_at: current.expires_at,
    };
    return jsonResponse(resp, 202);
  };

  try {
    const existingResp = await checkExisting();
    if (existingResp) return existingResp;
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
  }

  // New request: enforce UTC 23:55 cutoff, trusted IP, Turnstile, and HMAC secret
  const { utcDate, pastCutoff, secondsUntilNextUtcDay } = getUtcDateAndCutoff(nowSec);
  if (pastCutoff) {
    return jsonError(
      429,
      "QUOTA_EXHAUSTED",
      "本日の生成受付は終了しました（UTC 0:00以降に再開します）",
      secondsUntilNextUtcDay
    );
  }

  const clientIp = getTrustedClientIp(request);
  if (!clientIp) {
    return jsonError(503, "SERVICE_UNAVAILABLE", "接続元情報を検証できません");
  }

  let reqHost = "";
  try {
    reqHost = new URL(request.url).hostname;
  } catch {
    reqHost = "";
  }
  const turnstileRes = await verifyTurnstileToken(
    body.turnstile_token,
    "generate",
    clientIp,
    reqHost,
    env
  );
  if (!turnstileRes.ok) {
    return jsonError(turnstileRes.status, turnstileRes.code, turnstileRes.message);
  }

  if (!env.HMAC_SECRET || env.HMAC_SECRET.length < 8) {
    return jsonError(503, "SERVICE_UNAVAILABLE", "サーバー署名設定が不足しています");
  }

  const clientBucket = `gen:client:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `gen|client|${utcDate}|${clientId}`
  )}`;
  const ipBucket = `gen:ip:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `gen|ip|${utcDate}|${clientIp}`
  )}`;

  const expiresAt = nowSec + JOB_TTL_SECONDS;
  const rateLimitExpiresAt = nowSec + 172800;
  const inputPayloadStr = JSON.stringify({
    image_png_base64: body.image_png_base64 as string,
    graph: graphCheck.value,
    retry_context: retryContext,
  } satisfies StoredJobInputPayload);

  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO daily_quota (utc_date) VALUES (?) ON CONFLICT(utc_date) DO NOTHING").bind(
        utcDate
      ),
      env.DB.prepare(
        `UPDATE daily_quota
         SET reserved_count = reserved_count + 1,
             reserved_neurons = reserved_neurons + ?
         WHERE utc_date = ?`
      ).bind(DAILY_NEURONS_RESERVATION, utcDate),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(clientBucket, CLIENT_DAILY_GENERATION_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(ipBucket, IP_DAILY_GENERATION_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        `INSERT INTO jobs (
          job_id, job_token_hash, idempotency_key, request_hash, utc_date,
          status, error_code, input_payload, result_payload, partial_payload,
          created_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, 'QUEUED', NULL, ?, NULL, NULL, ?, ?)`
      ).bind(
        jobId,
        jobTokenHash,
        idempotencyKey,
        requestHash,
        utcDate,
        inputPayloadStr,
        nowSec,
        expiresAt
      ),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("UNIQUE constraint failed")) {
      try {
        const raceResp = await checkExisting();
        if (raceResp) return raceResp;
      } catch {
        return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
      }
      return jsonError(409, "CONFLICT", "重複した要求が競合しました");
    }
    if (msg.includes("BUSY")) {
      return jsonError(429, "BUSY", "現在AI生成が混み合っています。少し待ってから再試行してください", 5);
    }
    if (msg.includes("CHECK constraint failed")) {
      return jsonError(
        429,
        "QUOTA_EXHAUSTED",
        "本日の生成上限に達しました。UTC 0:00以降に再試行してください",
        secondsUntilNextUtcDay
      );
    }
    return jsonError(503, "SERVICE_UNAVAILABLE", "生成ジョブの受付に失敗しました");
  }

  try {
    await env.GENERATION_QUEUE.send({ job_id: jobId });
  } catch {
    return jsonError(503, "QUEUE_FAILED", "処理キューへの投入に失敗しました。再試行できます", 5);
  }

  const resp: GenerationCreateResponse = {
    job_id: jobId,
    status: "QUEUED",
    expires_at: expiresAt,
  };
  return jsonResponse(resp, 202);
}

export async function handleGetGeneration(
  jobId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(jobId)) {
    return jsonError(400, "INVALID_INPUT", "job_id が不正です");
  }
  const jobToken = extractBearerToken256(request);
  if (!jobToken) {
    return jsonError(401, "UNAUTHORIZED", "認証トークンが不正です");
  }

  let row: JobRow | null;
  try {
    row = await env.DB.prepare("SELECT * FROM jobs WHERE job_id = ?").bind(jobId).first<JobRow>();
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
  }

  if (!row) {
    return jsonError(404, "NOT_FOUND", "ジョブが見つかりません");
  }
  const tokenHash = await sha256Hex(jobToken);
  if (row.job_token_hash !== tokenHash) {
    return jsonError(401, "UNAUTHORIZED", "ジョブ認可が一致しません");
  }

  const current = await expireJobIfNeeded(env.DB, row, nowSec);
  if (current.status === "EXPIRED" || current.expires_at <= nowSec) {
    return jsonError(410, "EXPIRED", "ジョブの有効期限が切れました");
  }

  return jsonResponse(formatJobResponse(current), 200);
}

export async function handleDeleteGeneration(
  jobId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(jobId)) {
    return jsonError(400, "INVALID_INPUT", "job_id が不正です");
  }
  const jobToken = extractBearerToken256(request);
  if (!jobToken) {
    return jsonError(401, "UNAUTHORIZED", "認証トークンが不正です");
  }

  let row: JobRow | null;
  try {
    row = await env.DB.prepare("SELECT * FROM jobs WHERE job_id = ?").bind(jobId).first<JobRow>();
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
  }

  if (!row) {
    return jsonError(404, "NOT_FOUND", "ジョブが見つかりません");
  }
  const tokenHash = await sha256Hex(jobToken);
  if (row.job_token_hash !== tokenHash) {
    return jsonError(401, "UNAUTHORIZED", "ジョブ認可が一致しません");
  }

  if (row.expires_at <= nowSec) {
    await expireJobIfNeeded(env.DB, row, nowSec);
    return jsonError(410, "EXPIRED", "ジョブの有効期限が切れました");
  }

  if (!isTerminal(row.status)) {
    await env.DB.prepare(
      `UPDATE jobs
       SET status = 'CANCELLED', error_code = NULL, input_payload = ''
       WHERE job_id = ? AND status IN ('QUEUED', 'INTERPRETING') AND expires_at > ?`
    )
      .bind(jobId, nowSec)
      .run();
  }

  const refreshed = await env.DB.prepare("SELECT * FROM jobs WHERE job_id = ?")
    .bind(jobId)
    .first<JobRow>();
  if (!refreshed) {
    return jsonError(404, "NOT_FOUND", "ジョブが見つかりません");
  }
  if (refreshed.status === "EXPIRED") {
    return jsonError(410, "EXPIRED", "ジョブの有効期限が切れました");
  }
  return jsonResponse(formatJobResponse(refreshed), 200);
}

export async function handleGenerationQueueBatch(
  batch: MessageBatch<GenerationQueueMessage>,
  env: WorkerEnv,
  nowSecProvider: () => number = () => Math.floor(Date.now() / 1000)
): Promise<void> {
  for (const msg of batch.messages) {
    const jobId = msg.body?.job_id;
    if (!isValidBase64Url128(jobId)) {
      msg.ack();
      continue;
    }

    const nowStart = nowSecProvider();
    const { utcDate, pastCutoff } = getUtcDateAndCutoff(nowStart);

    // Reject / expire queued jobs if past UTC 23:55 cutoff or from a previous UTC day (spec 13.2, 17.2)
    if (pastCutoff) {
      await env.DB.prepare(
        `UPDATE jobs
         SET status = 'EXPIRED', error_code = 'EXPIRED', input_payload = ''
         WHERE job_id = ? AND status = 'QUEUED'`
      )
        .bind(jobId)
        .run();
      msg.ack();
      continue;
    }

    // Expire any queued job whose expires_at passed or utc_date !== today
    await env.DB.prepare(
      `UPDATE jobs
       SET status = 'EXPIRED', error_code = 'EXPIRED', input_payload = ''
       WHERE job_id = ? AND status = 'QUEUED' AND (expires_at <= ? OR utc_date != ?)`
    )
      .bind(jobId, nowStart, utcDate)
      .run();

    // Conditional claim: only 1 consumer execution succeeds (spec 13.2)
    const claimRes = await env.DB.prepare(
      `UPDATE jobs
       SET status = 'INTERPRETING'
       WHERE job_id = ? AND status = 'QUEUED' AND expires_at > ? AND utc_date = ?`
    )
      .bind(jobId, nowStart, utcDate)
      .run();

    if ((claimRes.meta?.changes ?? 0) !== 1) {
      msg.ack();
      continue;
    }

    const claimedRow = await env.DB.prepare("SELECT * FROM jobs WHERE job_id = ?")
      .bind(jobId)
      .first<JobRow>();
    if (!claimedRow || !claimedRow.input_payload) {
      msg.ack();
      continue;
    }

    let payload: StoredJobInputPayload;
    try {
      payload = JSON.parse(claimedRow.input_payload) as StoredJobInputPayload;
    } catch {
      await env.DB.prepare(
        `UPDATE jobs
         SET status = 'ERROR', error_code = 'INVALID_OUTPUT', input_payload = ''
         WHERE job_id = ? AND status = 'INTERPRETING'`
      )
        .bind(jobId)
        .run();
      msg.ack();
      continue;
    }

    const outcome = await runAiConstellationInference(payload, env);
    const nowFinish = nowSecProvider();

    if (outcome.ok) {
      await env.DB.prepare(
        `UPDATE jobs
         SET status = 'COMPLETED',
             error_code = NULL,
             result_payload = ?,
             partial_payload = NULL,
             input_payload = ''
         WHERE job_id = ? AND status = 'INTERPRETING' AND expires_at > ?`
      )
        .bind(JSON.stringify(outcome.result), jobId, nowFinish)
        .run();
    } else {
      await env.DB.prepare(
        `UPDATE jobs
         SET status = 'ERROR',
             error_code = ?,
             result_payload = NULL,
             partial_payload = ?,
             input_payload = ''
         WHERE job_id = ? AND status = 'INTERPRETING' AND expires_at > ?`
      )
        .bind(
          outcome.errorCode,
          outcome.partial ? JSON.stringify(outcome.partial) : null,
          jobId,
          nowFinish
        )
        .run();
    }

    // Also mark expired if inference ran past expires_at while still INTERPRETING
    await env.DB.prepare(
      `UPDATE jobs
       SET status = 'EXPIRED', error_code = 'EXPIRED', input_payload = ''
       WHERE job_id = ? AND status = 'INTERPRETING' AND expires_at <= ?`
    )
      .bind(jobId, nowFinish)
      .run();

    msg.ack();
  }
}
