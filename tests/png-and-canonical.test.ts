import { describe, expect, it } from "vitest";
import {
  canonicalizeJson,
  computeRequestHash,
  parseJsonStrict,
} from "../src/shared/canonical-json";
import {
  generateBase64Url128,
  generateBase64Url256,
  isValidBase64Url128,
  isValidBase64Url256,
  jobIdToLocalUlid,
} from "../src/shared/ids";
import { bytesToBase64, encodeCleanPng } from "../src/shared/png-encoder";
import { crc32, decodeStrictBase64, validatePngBytes } from "../src/shared/png-validator";

describe("IDs, Canonical JSON, and strict PNG validation (API-01)", () => {
  it("generates and validates 128-bit and 256-bit Base64URL and converts job_id to 26-char ULID", () => {
    for (let i = 0; i < 20; i++) {
      const id128 = generateBase64Url128();
      const tok256 = generateBase64Url256();
      expect(id128).toHaveLength(22);
      expect(tok256).toHaveLength(43);
      expect(isValidBase64Url128(id128)).toBe(true);
      expect(isValidBase64Url256(tok256)).toBe(true);

      const ulid = jobIdToLocalUlid(id128);
      expect(ulid).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
      expect(jobIdToLocalUlid(id128)).toBe(ulid);
    }

    // Non-zero spare trailing bits must be rejected
    expect(isValidBase64Url128("AAAAAAAAAAAAAAAAAAAAAB")).toBe(false);
    expect(isValidBase64Url256("A".repeat(42) + "B")).toBe(false);
  });

  it("rejects duplicate JSON keys and canonicalizes per RFC 8785", async () => {
    expect(parseJsonStrict('{"a":1,"b":2}').ok).toBe(true);
    expect(parseJsonStrict('{"a":1,"a":2}').ok).toBe(false);
    expect(parseJsonStrict('{"a":1,"\\u0061":2}').ok).toBe(false);
    expect(parseJsonStrict('{"nested":{"x":1,"x":2}}').ok).toBe(false);

    expect(canonicalizeJson({ b: 1, a: -0, c: [true, null] })).toBe('{"a":0,"b":1,"c":[true,null]}');
    expect(() => canonicalizeJson({ x: Number.NaN })).toThrow();

    const h1 = await computeRequestHash({ b: 2, a: 1 }, new Uint8Array([1, 2, 3]));
    const h2 = await computeRequestHash({ a: 1, b: 2 }, new Uint8Array([1, 2, 3]));
    const h3 = await computeRequestHash({ a: 1, b: 2 }, new Uint8Array([1, 2, 4]));
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it("encodes clean 512x512 PNG and enforces strict Base64/PNG validation", async () => {
    const pixels = new Uint8Array(512 * 512);
    pixels[0] = 1;
    pixels[512 * 256 + 256] = 1;
    const png = await encodeCleanPng({
      width: 512,
      height: 512,
      colorType: 3,
      pixels,
      paletteRgb: new Uint8Array([0, 0, 0, 255, 255, 255]),
    });

    expect(png.byteLength).toBeLessThan(128 * 1024);
    expect(validatePngBytes(png, [[512, 512]], 128 * 1024).ok).toBe(true);
    expect(validatePngBytes(png, [[1200, 630]], 128 * 1024).ok).toBe(false);

    const b64 = bytesToBase64(png);
    const decoded = decodeStrictBase64(b64, 128 * 1024);
    expect(decoded.ok).toBe(true);

    // Reject non-standard URL-safe chars or non-zero padding bits
    expect(decodeStrictBase64("AA==", 100).ok).toBe(true);
    expect(decodeStrictBase64("AB==", 100).ok).toBe(false);
    expect(decodeStrictBase64("AA", 100).ok).toBe(false);

    // Corrupted CRC
    const badCrc = new Uint8Array(png);
    badCrc[badCrc.length - 1] = (badCrc[badCrc.length - 1] ?? 0) ^ 0xff;
    expect(validatePngBytes(badCrc, [[512, 512]], 128 * 1024).ok).toBe(false);

    // Trailing bytes after IEND
    const trailing = new Uint8Array(png.length + 1);
    trailing.set(png);
    trailing[png.length] = 0;
    expect(validatePngBytes(trailing, [[512, 512]], 128 * 1024).ok).toBe(false);

    // Disallowed tEXt chunk before IEND
    const textData = new TextEncoder().encode("Comment\0hi");
    const textChunk = new Uint8Array(12 + textData.length);
    new DataView(textChunk.buffer).setUint32(0, textData.length, false);
    textChunk.set([0x74, 0x45, 0x58, 0x74], 4); // tEXt
    textChunk.set(textData, 8);
    new DataView(textChunk.buffer).setUint32(
      8 + textData.length,
      crc32(textChunk, 4, 8 + textData.length),
      false
    );
    const withText = new Uint8Array(png.length + textChunk.length);
    withText.set(png.subarray(0, png.length - 12), 0);
    withText.set(textChunk, png.length - 12);
    withText.set(png.subarray(png.length - 12), png.length - 12 + textChunk.length);
    expect(validatePngBytes(withText, [[512, 512]], 128 * 1024).ok).toBe(false);
  });
});
