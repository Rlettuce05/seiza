import {
  computeRequestHash,
  hmacSha256Hex,
  parseJsonStrict,
  sha256Hex,
} from "../src/shared/canonical-json";
import { isValidStarId, normalizeGraph } from "../src/shared/graph";
import { generateBase64Url128, isValidBase64Url128 } from "../src/shared/ids";
import { OGP_ALLOWED_DIMENSIONS } from "../src/shared/png-quantizer";
import { decodeStrictBase64, validatePngBytes } from "../src/shared/png-validator";
import {
  CATALOG_VERSION,
  MAX_EDGES,
  SCHEMA_VERSION,
  type AnchorData,
  type ConstellationType,
  type Edge,
  type PublicConstellation,
  type StarID,
  type VectorIllustration,
} from "../src/shared/types";
import {
  isValidMotif,
  isValidName,
  validateAnchorData,
  validateIllustration,
} from "../src/shared/vector-validator";
import { verifySharedConstellationConsistency } from "./catalog-index";
import {
  CLIENT_DAILY_REPORT_LIMIT,
  CLIENT_DAILY_SHARE_LIMIT,
  IP_DAILY_REPORT_LIMIT,
  IP_DAILY_SHARE_LIMIT,
  MAX_REPORT_BODY_BYTES,
  MAX_SHARE_BODY_BYTES,
  MAX_SHARE_CONSTELLATION_BYTES,
  MAX_SHARE_OGP_PNG_BYTES,
  REVOKED_RETENTION_SECONDS,
  SHARE_RETENTION_DAYS,
  getUtcDateAndCutoff,
  isShareExpired,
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

interface ShareRow {
  share_id: string;
  idempotency_key: string;
  delete_token_hash: string;
  request_hash: string;
  payload_json: string;
  published_at: number;
  last_accessed_date: string;
}

interface RevokedShareRow {
  share_id: string;
  idempotency_key: string;
  delete_token_hash: string;
  expires_at: number;
}

interface StoredPublicPayload {
  name: string;
  motif: string;
  type: ConstellationType;
  stars: StarID[];
  edges: Edge[];
  illustration: VectorIllustration;
  anchor: AnchorData;
  parent_share_id: string | null;
  catalog_version: string;
  schema_version: 2;
}

const CRAWLER_UA_RE =
  /bot|crawler|spider|preview|facebookexternalhit|twitterbot|discordbot|slackbot/i;

const REPORT_REASONS = new Set(["SPAM", "INAPPROPRIATE", "COPYRIGHT", "OTHER"]);

const SHARE_HTML_CSP =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'";

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return false;
  }
  return true;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function htmlResponse(html: string, status: number): Response {
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": SHARE_HTML_CSP,
    },
  });
}

function errorHtmlPage(status: number, title: string, message: string): Response {
  const html = `<!doctype html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)} - 星むすび</title>
  <style>
    body { margin: 0; font-family: system-ui, sans-serif; background: #080F20; color: #F3F0E8; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 24px; }
    .card { max-width: 440px; padding: 24px; background: #121C2F; border: 1px solid rgba(181,193,210,0.22); border-radius: 12px; text-align: center; }
    h1 { font-size: 18px; color: #E8D8A8; margin: 0 0 10px; }
    p { font-size: 14px; color: #B5C1D2; line-height: 1.6; margin: 0 0 16px; }
    a { color: #A8C8FF; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <a href="/">星空トップへ戻る</a>
  </div>
</body>
</html>`;
  return htmlResponse(html, status);
}

function validateConstellationForShare(
  raw: unknown
): { ok: true; value: StoredPublicPayload } | { ok: false; status: number; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, status: 400, error: "constellation はオブジェクトである必要があります" };
  }
  const allowedKeys = [
    "name",
    "motif",
    "type",
    "stars",
    "edges",
    "illustration",
    "anchor",
    "parent_share_id",
    "catalog_version",
    "schema_version",
  ];
  if (!hasOnlyKeys(raw, allowedKeys)) {
    return { ok: false, status: 400, error: "constellation に許可されていないキーが含まれています" };
  }

  const byteLen = new TextEncoder().encode(JSON.stringify(raw)).byteLength;
  if (byteLen > MAX_SHARE_CONSTELLATION_BYTES) {
    return { ok: false, status: 413, error: "constellation が 64 KiB 上限を超えています" };
  }

  if (raw.schema_version !== SCHEMA_VERSION) {
    return { ok: false, status: 400, error: "schema_version は 2 である必要があります" };
  }
  if (raw.catalog_version !== CATALOG_VERSION) {
    return { ok: false, status: 400, error: "未知の catalog_version です" };
  }
  if (raw.parent_share_id !== null && !isValidBase64Url128(raw.parent_share_id)) {
    return { ok: false, status: 400, error: "parent_share_id が不正です" };
  }
  if (!isValidName(raw.name) || !isValidMotif(raw.motif)) {
    return { ok: false, status: 400, error: "星座名またはモチーフが不正です" };
  }
  if (raw.type !== "existing" && raw.type !== "generated" && raw.type !== "canis_minor") {
    return { ok: false, status: 400, error: "type が不正です" };
  }

  if (!Array.isArray(raw.edges) || raw.edges.length < 1 || raw.edges.length > MAX_EDGES) {
    return { ok: false, status: 400, error: "edges の件数が不正です" };
  }
  const rawEdges: Edge[] = [];
  for (let i = 0; i < raw.edges.length; i++) {
    const e = raw.edges[i];
    if (!Array.isArray(e) || e.length !== 2 || !isValidStarId(e[0]) || !isValidStarId(e[1])) {
      return { ok: false, status: 400, error: `edges[${i}] が不正です` };
    }
    if (e[0] === e[1]) {
      return { ok: false, status: 400, error: "自己ループは許可されません" };
    }
    rawEdges.push([e[0], e[1]]);
  }
  const norm = normalizeGraph(rawEdges);
  if (norm.edges.length !== raw.edges.length) {
    return { ok: false, status: 400, error: "重複エッジは許可されません" };
  }

  if (!Array.isArray(raw.stars) || raw.stars.length !== norm.stars.length) {
    return { ok: false, status: 400, error: "stars がエッジ端点集合と一致しません" };
  }
  const sortedInputStars = [...raw.stars].map((s) => String(s)).sort();
  for (let i = 0; i < norm.stars.length; i++) {
    if (sortedInputStars[i] !== norm.stars[i]) {
      return { ok: false, status: 400, error: "stars がエッジ端点集合と一致しません" };
    }
  }

  const illusCheck = validateIllustration(raw.illustration);
  if (!illusCheck.ok || !illusCheck.value) {
    return { ok: false, status: 400, error: illusCheck.error ?? "illustration が不正です" };
  }
  const anchorCheck = validateAnchorData(raw.anchor);
  if (!anchorCheck.ok || !anchorCheck.value) {
    return { ok: false, status: 400, error: anchorCheck.error ?? "anchor が不正です" };
  }

  const payload: StoredPublicPayload = {
    name: raw.name,
    motif: raw.motif,
    type: raw.type,
    stars: norm.stars,
    edges: norm.edges,
    illustration: illusCheck.value,
    anchor: anchorCheck.value,
    parent_share_id: raw.parent_share_id,
    catalog_version: raw.catalog_version,
    schema_version: SCHEMA_VERSION,
  };

  const consistency = verifySharedConstellationConsistency(payload);
  if (!consistency.ok) {
    return { ok: false, status: 400, error: consistency.error };
  }

  return { ok: true, value: payload };
}

function buildShareUrlFromRequest(request: Request, shareId: string): string {
  const url = new URL(request.url);
  return `${url.origin}/s/${shareId}`;
}

export async function handlePostShare(
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  const deleteToken = extractBearerToken256(request);
  if (!deleteToken) {
    return jsonError(401, "UNAUTHORIZED", "削除用認証トークンが不正です");
  }
  const idempotencyKey = extractIdempotencyKey128(request);
  if (!idempotencyKey) {
    return jsonError(400, "INVALID_INPUT", "Idempotency-Key ヘッダーが不正です");
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_SHARE_BODY_BYTES);
  if (!bodyRes.ok) {
    return bodyRes.response;
  }

  const parsed = parseJsonStrict(bodyRes.text);
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return jsonError(400, "INVALID_INPUT", "JSON構文が不正です");
  }
  const body = parsed.value;
  if (
    !hasOnlyKeys(body, [
      "share_id",
      "client_id",
      "turnstile_token",
      "constellation",
      "preview_png_base64",
    ]) ||
    body.share_id === undefined ||
    body.client_id === undefined ||
    body.turnstile_token === undefined ||
    body.constellation === undefined ||
    body.preview_png_base64 === undefined
  ) {
    return jsonError(400, "INVALID_INPUT", "必須パラメータが不足しているか未知キーが含まれています");
  }

  if (!isValidBase64Url128(body.share_id) || !isValidBase64Url128(body.client_id)) {
    return jsonError(400, "INVALID_INPUT", "share_id または client_id が不正です");
  }
  const shareId = body.share_id;
  const clientId = body.client_id;

  const constCheck = validateConstellationForShare(body.constellation);
  if (!constCheck.ok) {
    return jsonError(
      constCheck.status,
      constCheck.status === 413 ? "PAYLOAD_TOO_LARGE" : "INVALID_INPUT",
      constCheck.error
    );
  }

  const pngDecode = decodeStrictBase64(body.preview_png_base64, MAX_SHARE_OGP_PNG_BYTES);
  if (!pngDecode.ok) {
    if (pngDecode.reason === "TOO_LARGE") {
      return jsonError(413, "PAYLOAD_TOO_LARGE", "OGP画像が 256 KiB 上限を超えています");
    }
    return jsonError(400, "INVALID_INPUT", "OGP画像のBase64形式が不正です");
  }
  const pngCheck = validatePngBytes(
    pngDecode.bytes,
    OGP_ALLOWED_DIMENSIONS,
    MAX_SHARE_OGP_PNG_BYTES
  );
  if (!pngCheck.ok) {
    return jsonError(400, "INVALID_INPUT", `OGP PNG形式が不正です: ${pngCheck.error}`);
  }

  const deleteTokenHash = await sha256Hex(deleteToken);
  const requestHash = await computeRequestHash(
    {
      share_id: shareId,
      client_id: clientId,
      constellation: constCheck.value,
    },
    pngDecode.bytes
  );

  const { utcDate, secondsUntilNextUtcDay } = getUtcDateAndCutoff(nowSec);

  const checkExistingOrRevoked = async (): Promise<Response | null> => {
    const revoked = await env.DB.prepare(
      "SELECT * FROM revoked_shares WHERE share_id = ? OR idempotency_key = ? LIMIT 1"
    )
      .bind(shareId, idempotencyKey)
      .first<RevokedShareRow>();
    if (revoked) {
      return jsonError(410, "REVOKED", "この共有はすでに公開停止または期限切れとなっています");
    }

    const existing = await env.DB.prepare(
      "SELECT * FROM shares WHERE share_id = ? OR idempotency_key = ? LIMIT 1"
    )
      .bind(shareId, idempotencyKey)
      .first<ShareRow>();
    if (!existing) return null;

    if (existing.delete_token_hash !== deleteTokenHash) {
      return jsonError(401, "UNAUTHORIZED", "削除トークンが一致しません");
    }
    if (
      existing.share_id !== shareId ||
      existing.idempotency_key !== idempotencyKey ||
      existing.request_hash !== requestHash
    ) {
      return jsonError(409, "CONFLICT", "同一IDまたは冪等性キーで異なる内容が送信されました");
    }
    if (isShareExpired(existing.last_accessed_date, utcDate)) {
      return jsonError(410, "EXPIRED", "この共有は保持期限が切れています");
    }

    return jsonResponse(
      {
        share_id: existing.share_id,
        share_url: buildShareUrlFromRequest(request, existing.share_id),
        expires_in_days: SHARE_RETENTION_DAYS,
      },
      200
    );
  };

  try {
    const existingResp = await checkExistingOrRevoked();
    if (existingResp) return existingResp;
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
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
    "share",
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

  const clientBucket = `share:client:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `share|client|${utcDate}|${clientId}`
  )}`;
  const ipBucket = `share:ip:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `share|ip|${utcDate}|${clientIp}`
  )}`;
  const rateLimitExpiresAt = nowSec + 172800;
  const payloadJson = JSON.stringify(constCheck.value);

  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO daily_quota (utc_date) VALUES (?) ON CONFLICT(utc_date) DO NOTHING"
      ).bind(utcDate),
      env.DB.prepare(
        "UPDATE daily_quota SET share_count = share_count + 1 WHERE utc_date = ?"
      ).bind(utcDate),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(clientBucket, CLIENT_DAILY_SHARE_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(ipBucket, IP_DAILY_SHARE_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        `INSERT INTO shares (
          share_id, idempotency_key, delete_token_hash, request_hash,
          payload_json, published_at, last_accessed_date
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        shareId,
        idempotencyKey,
        deleteTokenHash,
        requestHash,
        payloadJson,
        nowSec,
        utcDate
      ),
      env.DB.prepare(
        "INSERT INTO share_previews (share_id, image_blob) VALUES (?, ?)"
      ).bind(shareId, pngDecode.bytes),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("REVOKED")) {
      return jsonError(410, "REVOKED", "この共有はすでに公開停止されています");
    }
    if (msg.includes("SHARE_CAPACITY")) {
      return jsonError(
        429,
        "SHARE_CAPACITY",
        "共有データの総保存上限（500件）に達しています",
        3600
      );
    }
    if (msg.includes("UNIQUE constraint failed")) {
      try {
        const raceResp = await checkExistingOrRevoked();
        if (raceResp) return raceResp;
      } catch {
        return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
      }
      return jsonError(409, "CONFLICT", "重複した要求が競合しました");
    }
    if (msg.includes("CHECK constraint failed")) {
      return jsonError(
        429,
        "QUOTA_EXHAUSTED",
        "本日の共有公開上限に達しました。UTC 0:00以降に再試行してください",
        secondsUntilNextUtcDay
      );
    }
    return jsonError(503, "SERVICE_UNAVAILABLE", "共有公開の処理に失敗しました");
  }

  return jsonResponse(
    {
      share_id: shareId,
      share_url: buildShareUrlFromRequest(request, shareId),
      expires_in_days: SHARE_RETENTION_DAYS,
    },
    201
  );
}

export async function handleGetShare(
  shareId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(shareId)) {
    return jsonError(400, "INVALID_INPUT", "share_id が不正です");
  }

  let row: ShareRow | null;
  try {
    row = await env.DB.prepare("SELECT * FROM shares WHERE share_id = ?")
      .bind(shareId)
      .first<ShareRow>();
    if (!row) {
      const revoked = await env.DB.prepare("SELECT share_id FROM revoked_shares WHERE share_id = ?")
        .bind(shareId)
        .first<{ share_id: string }>();
      if (revoked) {
        return jsonError(410, "REVOKED", "この共有は公開停止または期限切れです");
      }
      return jsonError(404, "NOT_FOUND", "共有星座が見つかりません");
    }
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
  }

  const { utcDate } = getUtcDateAndCutoff(nowSec);
  if (isShareExpired(row.last_accessed_date, utcDate)) {
    return jsonError(410, "EXPIRED", "この共有は保持期限が切れました");
  }

  // Update last_accessed_date at most once per UTC day for non-crawler requests (spec 12.2, 16.4)
  const ua = request.headers.get("User-Agent") ?? "";
  if (!CRAWLER_UA_RE.test(ua) && row.last_accessed_date < utcDate) {
    try {
      await env.DB.prepare(
        "UPDATE shares SET last_accessed_date = ? WHERE share_id = ? AND last_accessed_date < ?"
      )
        .bind(utcDate, shareId, utcDate)
        .run();
    } catch {
      // Ignore update failure during valid read (spec 16.4)
    }
  }

  let payload: StoredPublicPayload;
  try {
    payload = JSON.parse(row.payload_json) as StoredPublicPayload;
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "共有データの読み込みに失敗しました");
  }

  // Explicit allow-list of public fields (spec 10.4)
  const publicResp: PublicConstellation = {
    share_id: row.share_id,
    name: payload.name,
    motif: payload.motif,
    type: payload.type,
    stars: payload.stars,
    edges: payload.edges,
    illustration: payload.illustration,
    anchor: payload.anchor,
    published_at: new Date(row.published_at * 1000).toISOString(),
    parent_share_id: payload.parent_share_id,
    catalog_version: payload.catalog_version,
    schema_version: payload.schema_version,
  };
  return jsonResponse(publicResp, 200);
}

export async function handleDeleteShare(
  shareId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(shareId)) {
    return jsonError(400, "INVALID_INPUT", "share_id が不正です");
  }
  const deleteToken = extractBearerToken256(request);
  if (!deleteToken) {
    return jsonError(401, "UNAUTHORIZED", "削除用認証トークンが不正です");
  }
  const tokenHash = await sha256Hex(deleteToken);

  try {
    const existing = await env.DB.prepare("SELECT * FROM shares WHERE share_id = ?")
      .bind(shareId)
      .first<ShareRow>();

    if (existing) {
      if (existing.delete_token_hash !== tokenHash) {
        return jsonError(401, "UNAUTHORIZED", "削除トークンが一致しません");
      }
      const revokedExpiresAt = nowSec + REVOKED_RETENTION_SECONDS;
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO revoked_shares (share_id, idempotency_key, delete_token_hash, expires_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(share_id) DO NOTHING`
        ).bind(existing.share_id, existing.idempotency_key, existing.delete_token_hash, revokedExpiresAt),
        env.DB.prepare("DELETE FROM shares WHERE share_id = ?").bind(shareId),
      ]);
      return jsonResponse({ share_id: shareId, status: "REVOKED" }, 200);
    }

    const revoked = await env.DB.prepare("SELECT * FROM revoked_shares WHERE share_id = ?")
      .bind(shareId)
      .first<RevokedShareRow>();
    if (!revoked) {
      return jsonError(404, "NOT_FOUND", "共有星座が見つかりません");
    }
    if (revoked.delete_token_hash !== tokenHash) {
      return jsonError(401, "UNAUTHORIZED", "削除トークンが一致しません");
    }
    return jsonResponse({ share_id: shareId, status: "REVOKED" }, 200);
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "公開停止処理に失敗しました");
  }
}

export async function handleGetSharePreview(
  shareId: string,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(shareId)) {
    return jsonError(400, "INVALID_INPUT", "share_id が不正です");
  }

  try {
    const row = await env.DB.prepare(
      `SELECT s.last_accessed_date, p.image_blob
       FROM shares s
       JOIN share_previews p ON p.share_id = s.share_id
       WHERE s.share_id = ?`
    )
      .bind(shareId)
      .first<{ last_accessed_date: string; image_blob: unknown }>();

    if (!row) {
      const revoked = await env.DB.prepare("SELECT share_id FROM revoked_shares WHERE share_id = ?")
        .bind(shareId)
        .first<{ share_id: string }>();
      if (revoked) {
        return jsonError(410, "REVOKED", "この共有は公開停止されています");
      }
      return jsonError(404, "NOT_FOUND", "プレビュー画像が見つかりません");
    }

    const { utcDate } = getUtcDateAndCutoff(nowSec);
    if (isShareExpired(row.last_accessed_date, utcDate)) {
      return jsonError(410, "EXPIRED", "この共有は保持期限が切れました");
    }

    let bytes: Uint8Array;
    if (row.image_blob instanceof Uint8Array) {
      bytes = row.image_blob;
    } else if (row.image_blob instanceof ArrayBuffer) {
      bytes = new Uint8Array(row.image_blob);
    } else if (Array.isArray(row.image_blob)) {
      bytes = new Uint8Array(row.image_blob as number[]);
    } else {
      return jsonError(503, "SERVICE_UNAVAILABLE", "画像データの取得に失敗しました");
    }

    const bodyCopy = new Uint8Array(bytes.byteLength);
    bodyCopy.set(bytes);
    return new Response(bodyCopy, {
      status: 200,
      headers: {
        "Content-Type": "image/png",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "プレビュー画像の取得に失敗しました");
  }
}

export async function handlePostReport(
  shareId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(shareId)) {
    return jsonError(400, "INVALID_INPUT", "share_id が不正です");
  }

  const bodyRes = await readJsonBodyWithLimit(request, MAX_REPORT_BODY_BYTES);
  if (!bodyRes.ok) {
    return bodyRes.response;
  }

  const parsed = parseJsonStrict(bodyRes.text);
  if (!parsed.ok || !isPlainObject(parsed.value)) {
    return jsonError(400, "INVALID_INPUT", "JSON構文が不正です");
  }
  const body = parsed.value;
  if (
    !hasOnlyKeys(body, ["client_id", "turnstile_token", "reason"]) ||
    !isValidBase64Url128(body.client_id) ||
    typeof body.reason !== "string" ||
    !REPORT_REASONS.has(body.reason)
  ) {
    return jsonError(400, "INVALID_INPUT", "通報パラメータが不正です");
  }
  const clientId = body.client_id;
  const reason = body.reason;

  const { utcDate, secondsUntilNextUtcDay } = getUtcDateAndCutoff(nowSec);

  try {
    const shareRow = await env.DB.prepare("SELECT last_accessed_date FROM shares WHERE share_id = ?")
      .bind(shareId)
      .first<{ last_accessed_date: string }>();
    if (!shareRow) {
      const revoked = await env.DB.prepare("SELECT share_id FROM revoked_shares WHERE share_id = ?")
        .bind(shareId)
        .first<{ share_id: string }>();
      if (revoked) {
        return jsonError(410, "REVOKED", "この共有はすでに公開停止されています");
      }
      return jsonError(404, "NOT_FOUND", "共有星座が見つかりません");
    }
    if (isShareExpired(shareRow.last_accessed_date, utcDate)) {
      return jsonError(410, "EXPIRED", "この共有は保持期限が切れました");
    }
  } catch {
    return jsonError(503, "SERVICE_UNAVAILABLE", "データベース接続エラーが発生しました");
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
    "report",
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

  const clientBucket = `report:client:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `report|client|${utcDate}|${clientId}`
  )}`;
  const ipBucket = `report:ip:${utcDate}:${await hmacSha256Hex(
    env.HMAC_SECRET,
    `report|ip|${utcDate}|${clientIp}`
  )}`;
  const rateLimitExpiresAt = nowSec + 172800;
  const reportId = generateBase64Url128();

  try {
    await env.DB.batch([
      env.DB.prepare(
        "INSERT INTO daily_quota (utc_date) VALUES (?) ON CONFLICT(utc_date) DO NOTHING"
      ).bind(utcDate),
      env.DB.prepare(
        "UPDATE daily_quota SET report_count = report_count + 1 WHERE utc_date = ?"
      ).bind(utcDate),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(clientBucket, CLIENT_DAILY_REPORT_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        `INSERT INTO rate_limits (bucket_key, count, max_count, expires_at)
         VALUES (?, 1, ?, ?)
         ON CONFLICT(bucket_key) DO UPDATE SET count = count + 1, expires_at = excluded.expires_at`
      ).bind(ipBucket, IP_DAILY_REPORT_LIMIT, rateLimitExpiresAt),
      env.DB.prepare(
        "INSERT INTO reports (report_id, share_id, reason, created_at) VALUES (?, ?, ?, ?)"
      ).bind(reportId, shareId, reason, nowSec),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("CHECK constraint failed")) {
      return jsonError(
        429,
        "QUOTA_EXHAUSTED",
        "本日の通報受付上限に達しました",
        secondsUntilNextUtcDay
      );
    }
    return jsonError(503, "SERVICE_UNAVAILABLE", "通報の受付に失敗しました");
  }

  return jsonResponse({ report_id: reportId }, 201);
}

export async function handleGetShareHtml(
  shareId: string,
  request: Request,
  env: WorkerEnv,
  nowSec = Math.floor(Date.now() / 1000)
): Promise<Response> {
  if (!isValidBase64Url128(shareId)) {
    return errorHtmlPage(404, "見つかりません", "指定された共有URLは無効です。");
  }

  let row: ShareRow | null;
  try {
    row = await env.DB.prepare("SELECT * FROM shares WHERE share_id = ?")
      .bind(shareId)
      .first<ShareRow>();
    if (!row) {
      const revoked = await env.DB.prepare("SELECT share_id FROM revoked_shares WHERE share_id = ?")
        .bind(shareId)
        .first<{ share_id: string }>();
      if (revoked) {
        return errorHtmlPage(
          410,
          "公開が停止されました",
          "この共有星座は作成者により公開停止されたか、保持期限が終了しました。"
        );
      }
      return errorHtmlPage(404, "見つかりません", "指定された共有星座は見つかりませんでした。");
    }
  } catch {
    return errorHtmlPage(503, "一時的なエラー", "現在共有ページを読み込めません。");
  }

  const { utcDate } = getUtcDateAndCutoff(nowSec);
  if (isShareExpired(row.last_accessed_date, utcDate)) {
    return errorHtmlPage(
      410,
      "保持期限が終了しました",
      "この共有星座は180日間の保持期限を経過したため閲覧できません。"
    );
  }

  let payload: StoredPublicPayload;
  try {
    payload = JSON.parse(row.payload_json) as StoredPublicPayload;
  } catch {
    return errorHtmlPage(503, "データエラー", "共有データの解析に失敗しました。");
  }

  const origin = new URL(request.url).origin;
  const escapedTitle = escapeHtml(`${payload.name} - 星むすび`);
  const escapedDesc = escapeHtml(`モチーフ：${payload.motif}｜実在の星空を結んで生まれた星座`);
  const escapedImageUrl = escapeHtml(`${origin}/api/shares/${shareId}/preview.png`);
  const escapedPageUrl = escapeHtml(`${origin}/s/${shareId}`);

  const ogMetaTags = [
    `<meta property="og:title" content="${escapedTitle}" />`,
    `<meta property="og:description" content="${escapedDesc}" />`,
    `<meta property="og:image" content="${escapedImageUrl}" />`,
    `<meta property="og:url" content="${escapedPageUrl}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
  ].join("\n    ");

  if (env.ASSETS) {
    try {
      // Static Assets redirects /index.html to its canonical root URL.
      const assetRes = await env.ASSETS.fetch(new URL("/", origin));
      if (assetRes.ok) {
        const baseHtml = await assetRes.text();
        const withTitle = baseHtml.replace(
          /<title>[\s\S]*?<\/title>/i,
          `<title>${escapedTitle}</title>`
        );
        const injected = withTitle.includes("</head>")
          ? withTitle.replace("</head>", `    ${ogMetaTags}\n  </head>`)
          : `${ogMetaTags}\n${withTitle}`;
        return htmlResponse(injected, 200);
      }
    } catch { /* Return an error page instead of an unusable success page. */ }
  }

  return errorHtmlPage(503, "一時的なエラー", "共有ページのアプリを読み込めません。時間をおいて再度お試しください。");
}
