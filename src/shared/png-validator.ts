const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10] as const;
const STRICT_B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export type Base64DecodeResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; reason: "INVALID_BASE64" | "TOO_LARGE"; error: string };

const B64_LOOKUP = (() => {
  const lut = new Int16Array(128).fill(-1);
  const alpha = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  for (let i = 0; i < alpha.length; i++) {
    lut[alpha.charCodeAt(i)] = i;
  }
  return lut;
})();

/**
 * Strict standard Base64 decoder (spec 15.2):
 * rejects URL-safe alphabet, whitespace, missing/invalid padding, non-zero trailing pad bits, or > maxDecodedBytes.
 */
export function decodeStrictBase64(b64: unknown, maxDecodedBytes: number): Base64DecodeResult {
  if (typeof b64 !== "string" || b64.length === 0 || b64.length % 4 !== 0) {
    return { ok: false, reason: "INVALID_BASE64", error: "Base64 length invalid" };
  }
  if (!STRICT_B64_RE.test(b64)) {
    return { ok: false, reason: "INVALID_BASE64", error: "Base64 characters invalid" };
  }

  let padding = 0;
  if (b64.endsWith("==")) padding = 2;
  else if (b64.endsWith("=")) padding = 1;

  const decodedLen = (b64.length / 4) * 3 - padding;
  if (decodedLen <= 0 || decodedLen > maxDecodedBytes) {
    return {
      ok: false,
      reason: decodedLen > maxDecodedBytes ? "TOO_LARGE" : "INVALID_BASE64",
      error: `Decoded length ${decodedLen} out of range (max ${maxDecodedBytes})`,
    };
  }

  const out = new Uint8Array(decodedLen);
  let outPos = 0;
  const groups = b64.length / 4;

  for (let g = 0; g < groups; g++) {
    const idx = g * 4;
    const isLast = g === groups - 1;
    const c0 = B64_LOOKUP[b64.charCodeAt(idx)]!;
    const c1 = B64_LOOKUP[b64.charCodeAt(idx + 1)]!;
    const c2 = isLast && padding === 2 ? 0 : B64_LOOKUP[b64.charCodeAt(idx + 2)]!;
    const c3 = isLast && padding >= 1 ? 0 : B64_LOOKUP[b64.charCodeAt(idx + 3)]!;

    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) {
      return { ok: false, reason: "INVALID_BASE64", error: "Invalid Base64 character" };
    }

    if (isLast && padding === 2 && (c1 & 0x0f) !== 0) {
      return { ok: false, reason: "INVALID_BASE64", error: "Non-zero padding bits" };
    }
    if (isLast && padding === 1 && (c2 & 0x03) !== 0) {
      return { ok: false, reason: "INVALID_BASE64", error: "Non-zero padding bits" };
    }

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    out[outPos++] = (triple >> 16) & 0xff;
    if (!isLast || padding < 2) {
      out[outPos++] = (triple >> 8) & 0xff;
    }
    if (!isLast || padding === 0) {
      out[outPos++] = triple & 0xff;
    }
  }

  return { ok: true, bytes: out };
}

export interface PngValidationResult {
  ok: boolean;
  width?: number;
  height?: number;
  error?: string;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function isValidColorTypeAndDepth(colorType: number, bitDepth: number): boolean {
  switch (colorType) {
    case 0:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8 || bitDepth === 16;
    case 2:
      return bitDepth === 8 || bitDepth === 16;
    case 3:
      return bitDepth === 1 || bitDepth === 2 || bitDepth === 4 || bitDepth === 8;
    case 4:
      return bitDepth === 8 || bitDepth === 16;
    case 6:
      return bitDepth === 8 || bitDepth === 16;
    default:
      return false;
  }
}

/**
 * Validate PNG signature, IHDR, dimensions, color/depth, non-interlaced, chunk boundaries, CRC32,
 * IDAT/IEND presence, and reject disallowed ancillary/APNG/text chunks (spec 15.2).
 */
export function validatePngBytes(
  bytes: Uint8Array,
  allowedDimensions: ReadonlyArray<readonly [number, number]>,
  maxBytes: number
): PngValidationResult {
  if (bytes.length < 45 || bytes.length > maxBytes) {
    return { ok: false, error: `PNG byte length invalid: ${bytes.length}` };
  }
  for (let i = 0; i < 8; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) {
      return { ok: false, error: "Invalid PNG signature" };
    }
  }

  let offset = 8;
  let chunkIndex = 0;
  let width = 0;
  let height = 0;
  let colorType = -1;
  let seenPlte = false;
  let seenTrns = false;
  let seenIdat = false;
  let endedIdat = false;
  let seenIend = false;

  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      return { ok: false, error: "Truncated PNG chunk header" };
    }
    const chunkLen = readUint32BE(bytes, offset);
    if (chunkLen >= 0x80000000 || offset + 12 + chunkLen > bytes.length) {
      return { ok: false, error: "PNG chunk length out of bounds" };
    }

    const type = String.fromCharCode(
      bytes[offset + 4]!,
      bytes[offset + 5]!,
      bytes[offset + 6]!,
      bytes[offset + 7]!
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + chunkLen;
    const expectedCrc = readUint32BE(bytes, dataEnd);
    const actualCrc = crc32(bytes, offset + 4, dataEnd);
    if (expectedCrc !== actualCrc) {
      return { ok: false, error: `CRC32 mismatch in ${type} chunk` };
    }

    if (chunkIndex === 0) {
      if (type !== "IHDR" || chunkLen !== 13) {
        return { ok: false, error: "First PNG chunk must be 13-byte IHDR" };
      }
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      const bitDepth = bytes[dataStart + 8]!;
      colorType = bytes[dataStart + 9]!;
      const compression = bytes[dataStart + 10]!;
      const filter = bytes[dataStart + 11]!;
      const interlace = bytes[dataStart + 12]!;

      const dimOk = allowedDimensions.some(([aw, ah]) => aw === width && ah === height);
      if (!dimOk) {
        return { ok: false, error: `Disallowed PNG dimensions: ${width}x${height}` };
      }
      if (!isValidColorTypeAndDepth(colorType, bitDepth)) {
        return { ok: false, error: `Invalid colorType=${colorType} bitDepth=${bitDepth}` };
      }
      if (compression !== 0 || filter !== 0 || interlace !== 0) {
        return { ok: false, error: "Unsupported PNG compression/filter/interlace" };
      }
    } else if (type === "PLTE") {
      if (seenPlte || seenIdat || (colorType !== 3 && colorType !== 2 && colorType !== 6)) {
        return { ok: false, error: "Invalid PLTE chunk placement or colorType" };
      }
      if (chunkLen < 3 || chunkLen > 768 || chunkLen % 3 !== 0) {
        return { ok: false, error: "Invalid PLTE chunk length" };
      }
      seenPlte = true;
    } else if (type === "tRNS") {
      if (seenTrns || seenIdat) {
        return { ok: false, error: "Invalid tRNS chunk placement" };
      }
      if (colorType === 3 && !seenPlte) {
        return { ok: false, error: "tRNS before PLTE for indexed PNG" };
      }
      if (colorType === 4 || colorType === 6 || chunkLen === 0) {
        return { ok: false, error: "Invalid tRNS for colorType" };
      }
      seenTrns = true;
    } else if (type === "IDAT") {
      if (endedIdat || (colorType === 3 && !seenPlte)) {
        return { ok: false, error: "Invalid IDAT ordering or missing PLTE" };
      }
      seenIdat = true;
    } else if (type === "IEND") {
      if (chunkLen !== 0 || !seenIdat || dataEnd + 4 !== bytes.length) {
        return { ok: false, error: "Invalid IEND chunk or trailing bytes" };
      }
      seenIend = true;
      endedIdat = true;
    } else {
      return { ok: false, error: `Disallowed PNG chunk: ${type}` };
    }

    if (seenIdat && type !== "IDAT" && type !== "IEND") {
      endedIdat = true;
    }

    offset = dataEnd + 4;
    chunkIndex++;
  }

  if (!seenIdat || !seenIend) {
    return { ok: false, error: "Missing IDAT or IEND" };
  }

  return { ok: true, width, height };
}
