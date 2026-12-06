const TEXT_ENCODER = new TextEncoder();

export interface JsonParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

/**
 * Strict JSON parser that rejects duplicate object keys at any nesting depth (spec 16.1).
 */
export function parseJsonStrict(raw: string): JsonParseResult {
  const dupCheck = detectDuplicateJsonKeys(raw);
  if (!dupCheck.ok) {
    return { ok: false, error: dupCheck.error };
  }
  try {
    const value: unknown = JSON.parse(raw);
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Invalid JSON",
    };
  }
}

type Frame =
  | { kind: "obj"; expectKey: boolean; justParsedKey: boolean; keys: Set<string> }
  | { kind: "arr" };

function detectDuplicateJsonKeys(raw: string): { ok: boolean; error?: string } {
  const stack: Frame[] = [];
  const len = raw.length;
  let i = 0;

  while (i < len) {
    const ch = raw.charCodeAt(i);
    // Skip JSON whitespace
    if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
      i++;
      continue;
    }

    if (ch === 0x7b /* { */) {
      const top = stack[stack.length - 1];
      if (top?.kind === "obj") {
        if (top.expectKey || top.justParsedKey) {
          return { ok: false, error: "Unexpected '{' in object key position" };
        }
      }
      stack.push({ kind: "obj", expectKey: true, justParsedKey: false, keys: new Set<string>() });
      i++;
      continue;
    }

    if (ch === 0x7d /* } */) {
      const popped = stack.pop();
      if (!popped || popped.kind !== "obj") {
        return { ok: false, error: "Mismatched '}'" };
      }
      i++;
      continue;
    }

    if (ch === 0x5b /* [ */) {
      const top = stack[stack.length - 1];
      if (top?.kind === "obj" && (top.expectKey || top.justParsedKey)) {
        return { ok: false, error: "Unexpected '[' in object key position" };
      }
      stack.push({ kind: "arr" });
      i++;
      continue;
    }

    if (ch === 0x5d /* ] */) {
      const popped = stack.pop();
      if (!popped || popped.kind !== "arr") {
        return { ok: false, error: "Mismatched ']'" };
      }
      i++;
      continue;
    }

    if (ch === 0x3a /* : */) {
      const top = stack[stack.length - 1];
      if (!top || top.kind !== "obj" || !top.justParsedKey) {
        return { ok: false, error: "Unexpected ':'" };
      }
      top.justParsedKey = false;
      top.expectKey = false;
      i++;
      continue;
    }

    if (ch === 0x2c /* , */) {
      const top = stack[stack.length - 1];
      if (top?.kind === "obj") {
        if (top.expectKey || top.justParsedKey) {
          return { ok: false, error: "Unexpected ',' in object" };
        }
        top.expectKey = true;
      }
      i++;
      continue;
    }

    if (ch === 0x22 /* " */) {
      const start = i;
      i++;
      let closed = false;
      while (i < len) {
        const c = raw.charCodeAt(i);
        if (c === 0x5c /* \ */) {
          i += 2;
          continue;
        }
        if (c === 0x22 /* " */) {
          i++;
          closed = true;
          break;
        }
        i++;
      }
      if (!closed) {
        return { ok: false, error: "Unterminated string" };
      }
      const top = stack[stack.length - 1];
      if (top?.kind === "obj" && top.expectKey) {
        let decodedKey: string;
        try {
          decodedKey = JSON.parse(raw.slice(start, i)) as string;
        } catch {
          return { ok: false, error: "Invalid string escape in key" };
        }
        if (top.keys.has(decodedKey)) {
          return { ok: false, error: `Duplicate JSON key: ${decodedKey}` };
        }
        top.keys.add(decodedKey);
        top.expectKey = false;
        top.justParsedKey = true;
      }
      continue;
    }

    // Number / literal token
    while (i < len) {
      const c = raw.charCodeAt(i);
      if (
        c === 0x20 ||
        c === 0x09 ||
        c === 0x0a ||
        c === 0x0d ||
        c === 0x2c ||
        c === 0x3a ||
        c === 0x7d ||
        c === 0x5d
      ) {
        break;
      }
      i++;
    }
  }

  return { ok: true };
}

/**
 * Deterministic JSON serialization following RFC 8785 (JCS).
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null) return "null";
  const t = typeof value;
  if (t === "boolean") return value ? "true" : "false";
  if (t === "number") {
    if (!Number.isFinite(value)) {
      throw new Error("Non-finite number cannot be canonicalized");
    }
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (t === "string") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      const el = value[i];
      parts.push(el === undefined ? "null" : canonicalizeJson(el));
    }
    return `[${parts.join(",")}]`;
  }
  if (t === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const parts: string[] = [];
    for (const k of keys) {
      const v = obj[k];
      if (v === undefined) continue;
      parts.push(`${JSON.stringify(k)}:${canonicalizeJson(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  throw new Error(`Unsupported JSON value type: ${t}`);
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const raw = typeof data === "string" ? TEXT_ENCODER.encode(data) : data;
  const copy = new Uint8Array(raw.byteLength);
  copy.set(raw);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return toHex(digest);
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const keyBytes = TEXT_ENCODER.encode(secret);
  const msgBytes = TEXT_ENCODER.encode(message);
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, msgBytes);
  return toHex(sig);
}

export async function computeRequestHash(
  canonicalPayloadObj: unknown,
  decodedImageBytes: Uint8Array
): Promise<string> {
  const imageSha256 = await sha256Hex(decodedImageBytes);
  const envelope = canonicalizeJson({
    payload: canonicalPayloadObj,
    image_sha256: imageSha256,
  });
  return sha256Hex(envelope);
}
