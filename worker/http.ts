import { isValidBase64Url128, isValidBase64Url256 } from "../src/shared/ids";
import type { ApiError } from "../src/shared/types";

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...extraHeaders,
    },
  });
}

export function jsonError(
  status: number,
  code: string,
  message: string,
  retryAfterSeconds: number | null = null
): Response {
  const body: ApiError = {
    error: {
      code,
      message,
      retry_after_seconds: retryAfterSeconds,
    },
  };
  const extra: Record<string, string> = {};
  if (status === 429 && retryAfterSeconds !== null) {
    extra["Retry-After"] = String(Math.max(1, Math.ceil(retryAfterSeconds)));
  }
  return jsonResponse(body, status, extra);
}

export function extractBearerToken256(request: Request): string | null {
  const auth = request.headers.get("Authorization");
  if (!auth || !auth.startsWith("Bearer ")) return null;
  const token = auth.slice(7).trim();
  return isValidBase64Url256(token) ? token : null;
}

export function extractIdempotencyKey128(request: Request): string | null {
  const key = request.headers.get("Idempotency-Key");
  if (!key) return null;
  const trimmed = key.trim();
  return isValidBase64Url128(trimmed) ? trimmed : null;
}

export function getTrustedClientIp(request: Request): string | null {
  const cfIp = request.headers.get("CF-Connecting-IP");
  if (cfIp && cfIp.trim().length > 0) {
    return cfIp.trim();
  }
  try {
    const url = new URL(request.url);
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "::1") {
      return "127.0.0.1";
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

export type BodyReadResult =
  | { ok: true; text: string }
  | { ok: false; response: Response };

export async function readJsonBodyWithLimit(
  request: Request,
  maxBytes: number
): Promise<BodyReadResult> {
  if (request.headers.get("Content-Encoding")) {
    return {
      ok: false,
      response: jsonError(415, "UNSUPPORTED_MEDIA_TYPE", "圧縮ボディは受理できません"),
    };
  }
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    return {
      ok: false,
      response: jsonError(415, "UNSUPPORTED_MEDIA_TYPE", "Content-Type は application/json が必要です"),
    };
  }

  const contentLengthStr = request.headers.get("Content-Length");
  if (contentLengthStr !== null) {
    const contentLength = Number(contentLengthStr);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      return {
        ok: false,
        response: jsonError(413, "PAYLOAD_TOO_LARGE", "リクエストサイズが上限を超えています"),
      };
    }
  }

  if (!request.body) {
    return {
      ok: false,
      response: jsonError(400, "INVALID_INPUT", "リクエストボディが空です"),
    };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        return {
          ok: false,
          response: jsonError(413, "PAYLOAD_TOO_LARGE", "リクエストサイズが上限を超えています"),
        };
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }

  return {
    ok: true,
    text: new TextDecoder("utf-8").decode(merged),
  };
}
