const BASE64URL_128_RE = /^[A-Za-z0-9_-]{21}[AQgw]$/;
const BASE64URL_256_RE = /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64UrlToBytes(s: string): Uint8Array {
  const std = s.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (std.length % 4)) % 4;
  const bin = atob(std + "=".repeat(padLen));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function generateBase64Url128(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function generateBase64Url256(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export function isValidBase64Url128(s: unknown): s is string {
  return typeof s === "string" && BASE64URL_128_RE.test(s);
}

export function isValidBase64Url256(s: unknown): s is string {
  return typeof s === "string" && BASE64URL_256_RE.test(s);
}

/**
 * Convert a 22-char Base64URL (128-bit) job_id into a deterministic 26-char Crockford Base32 ULID (spec 13.2).
 */
export function jobIdToLocalUlid(jobId: string): string {
  if (!isValidBase64Url128(jobId)) {
    throw new Error(`Invalid 128-bit Base64URL job_id: ${jobId}`);
  }
  const bytes = base64UrlToBytes(jobId);
  // 26 Crockford chars = 130 bits, top 2 bits are 0 followed by 128 bits of bytes[0..15]
  const chars = new Array<string>(26);
  let bitBuffer = 0;
  let bitCount = 2; // 2 leading zero bits
  let outIdx = 0;
  for (let i = 0; i < 16; i++) {
    bitBuffer = (bitBuffer << 8) | bytes[i]!;
    bitCount += 8;
    while (bitCount >= 5) {
      bitCount -= 5;
      chars[outIdx++] = CROCKFORD[(bitBuffer >> bitCount) & 0x1f]!;
    }
  }
  return chars.join("");
}
