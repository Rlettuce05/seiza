import { crc32 } from "./png-validator";

function writeUint32BE(buf: Uint8Array, offset: number, val: number): void {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  writeUint32BE(chunk, 0, data.length);
  chunk[4] = type.charCodeAt(0);
  chunk[5] = type.charCodeAt(1);
  chunk[6] = type.charCodeAt(2);
  chunk[7] = type.charCodeAt(3);
  chunk.set(data, 8);
  const c = crc32(chunk, 4, 8 + data.length);
  writeUint32BE(chunk, 8 + data.length, c);
  return chunk;
}

function adler32(data: Uint8Array): number {
  let s1 = 1;
  let s2 = 0;
  const MOD = 65521;
  for (let i = 0; i < data.length; i++) {
    s1 = (s1 + data[i]!) % MOD;
    s2 = (s2 + s1) % MOD;
  }
  return ((s2 << 16) | s1) >>> 0;
}

function deflateStoredZlib(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  let pos = 0;
  out[pos++] = 0x78; // CMF: deflate, 32K window
  out[pos++] = 0x01; // FLG: FCHECK

  let srcPos = 0;
  for (let b = 0; b < blocks; b++) {
    const remaining = raw.length - srcPos;
    const len = Math.min(maxBlock, remaining);
    const isLast = b === blocks - 1;
    out[pos++] = isLast ? 0x01 : 0x00;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(srcPos, srcPos + len), pos);
    pos += len;
    srcPos += len;
  }

  writeUint32BE(out, pos, adler32(raw));
  return out;
}

async function compressZlib(raw: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== "undefined") {
    try {
      const cs = new CompressionStream("deflate");
      const writer = cs.writable.getWriter();
      const copy = new Uint8Array(raw.byteLength);
      copy.set(raw);
      void writer.write(copy);
      void writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      const compressed = new Uint8Array(buf);
      if (compressed.length >= 6) {
        return compressed;
      }
    } catch {
      // Fallback to stored zlib block if deflate stream is unavailable
    }
  }
  return deflateStoredZlib(raw);
}

export interface EncodePngOptions {
  width: number;
  height: number;
  colorType: 0 | 3; // 0 = 8-bit grayscale, 3 = 8-bit indexed
  pixels: Uint8Array; // width * height bytes
  paletteRgb?: Uint8Array; // required for colorType 3 (length = 3 * numColors)
}

/**
 * Encode a clean PNG containing only IHDR (+ PLTE if indexed) + IDAT + IEND.
 * Guarantees compatibility with strict server PNG validator (spec 6.2, 9.4, 15.2).
 */
export async function encodeCleanPng(opts: EncodePngOptions): Promise<Uint8Array> {
  const { width, height, colorType, pixels, paletteRgb } = opts;
  if (pixels.length !== width * height) {
    throw new Error(`Expected ${width * height} pixels, got ${pixels.length}`);
  }
  if (colorType === 3 && (!paletteRgb || paletteRgb.length < 3 || paletteRgb.length % 3 !== 0)) {
    throw new Error("Indexed PNG requires valid paletteRgb");
  }

  const ihdr = new Uint8Array(13);
  writeUint32BE(ihdr, 0, width);
  writeUint32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // non-interlaced

  const scanlines = new Uint8Array(height * (1 + width));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (1 + width);
    scanlines[rowOff] = 0; // filter type 0
    scanlines.set(pixels.subarray(y * width, (y + 1) * width), rowOff + 1);
  }

  const zlibData = await compressZlib(scanlines);
  const chunks: Uint8Array[] = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    makeChunk("IHDR", ihdr),
  ];
  if (colorType === 3 && paletteRgb) {
    chunks.push(makeChunk("PLTE", paletteRgb));
  }
  chunks.push(makeChunk("IDAT", zlibData));
  chunks.push(makeChunk("IEND", new Uint8Array(0)));

  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const out = new Uint8Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}
