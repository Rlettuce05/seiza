import { encodeCleanPng } from "./png-encoder";
import { validatePngBytes } from "./png-validator";

export const MAX_OGP_PNG_BYTES = 256 * 1024; // 262,144 bytes

export const OGP_ALLOWED_DIMENSIONS: ReadonlyArray<readonly [number, number]> = [
  [1200, 630],
  [960, 504],
  [800, 420],
];

const OGP_ATTEMPT_SCHEDULE: ReadonlyArray<{ width: number; height: number; maxColors: number }> = [
  { width: 1200, height: 630, maxColors: 256 },
  { width: 960, height: 504, maxColors: 256 },
  { width: 800, height: 420, maxColors: 256 },
  { width: 800, height: 420, maxColors: 128 },
  { width: 800, height: 420, maxColors: 64 },
  { width: 800, height: 420, maxColors: 32 },
];

export interface QuantizedResult {
  pixels: Uint8Array;
  paletteRgb: Uint8Array;
  colorCount: number;
}

interface ColorBox {
  start: number;
  end: number;
  totalCount: number;
  minR: number;
  maxR: number;
  minG: number;
  maxG: number;
  minB: number;
  maxB: number;
  longestAxis: 0 | 1 | 2;
  maxRange: number;
}

/**
 * Median-cut color quantization on 5-5-5 RGB histogram bins (spec 9.4).
 */
export function quantizeRgbaMedianCut(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxColors: number
): QuantizedResult {
  const targetColors = Math.max(2, Math.min(256, Math.floor(maxColors)));
  const pixelCount = width * height;
  if (rgba.length < pixelCount * 4) {
    throw new Error(`RGBA buffer too small: expected ${pixelCount * 4}, got ${rgba.length}`);
  }

  const HIST_SIZE = 32768;
  const counts = new Uint32Array(HIST_SIZE);
  const sumR = new Float64Array(HIST_SIZE);
  const sumG = new Float64Array(HIST_SIZE);
  const sumB = new Float64Array(HIST_SIZE);
  const pixelBins = new Uint16Array(pixelCount);

  for (let i = 0; i < pixelCount; i++) {
    const base = i * 4;
    const r = rgba[base]!;
    const g = rgba[base + 1]!;
    const b = rgba[base + 2]!;
    const bin = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    pixelBins[i] = bin;
    counts[bin]!++;
    sumR[bin]! += r;
    sumG[bin]! += g;
    sumB[bin]! += b;
  }

  const activeBinsList: number[] = [];
  for (let bin = 0; bin < HIST_SIZE; bin++) {
    if (counts[bin]! > 0) {
      activeBinsList.push(bin);
    }
  }
  const bins = new Uint16Array(activeBinsList);

  const binR = (bin: number) => (bin >> 10) & 31;
  const binG = (bin: number) => (bin >> 5) & 31;
  const binB = (bin: number) => bin & 31;

  const makeBox = (start: number, end: number): ColorBox => {
    let minR = 31;
    let maxR = 0;
    let minG = 31;
    let maxG = 0;
    let minB = 31;
    let maxB = 0;
    let totalCount = 0;

    for (let i = start; i < end; i++) {
      const bin = bins[i]!;
      totalCount += counts[bin]!;
      const r = binR(bin);
      const g = binG(bin);
      const b = binB(bin);
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
      if (g < minG) minG = g;
      if (g > maxG) maxG = g;
      if (b < minB) minB = b;
      if (b > maxB) maxB = b;
    }

    const rRange = maxR - minR;
    const gRange = maxG - minG;
    const bRange = maxB - minB;
    let longestAxis: 0 | 1 | 2 = 0;
    let maxRange = rRange;
    if (gRange > maxRange) {
      maxRange = gRange;
      longestAxis = 1;
    }
    if (bRange > maxRange) {
      maxRange = bRange;
      longestAxis = 2;
    }

    return {
      start,
      end,
      totalCount,
      minR,
      maxR,
      minG,
      maxG,
      minB,
      maxB,
      longestAxis,
      maxRange,
    };
  };

  let paletteRgb: Uint8Array;
  let colorCount: number;

  if (bins.length <= targetColors) {
    colorCount = Math.max(1, bins.length);
    paletteRgb = new Uint8Array(colorCount * 3);
    const binToPal = new Uint8Array(HIST_SIZE);
    for (let i = 0; i < bins.length; i++) {
      const bin = bins[i]!;
      const c = counts[bin]!;
      paletteRgb[i * 3] = Math.round(sumR[bin]! / c);
      paletteRgb[i * 3 + 1] = Math.round(sumG[bin]! / c);
      paletteRgb[i * 3 + 2] = Math.round(sumB[bin]! / c);
      binToPal[bin] = i;
    }
    const pixels = new Uint8Array(pixelCount);
    for (let i = 0; i < pixelCount; i++) {
      pixels[i] = binToPal[pixelBins[i]!]!;
    }
    return { pixels, paletteRgb, colorCount };
  }

  const boxes: ColorBox[] = [makeBox(0, bins.length)];

  while (boxes.length < targetColors) {
    // Pick splittable box with largest range (tie-broken by pixel count)
    let bestIdx = -1;
    let bestScore = -1;
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      if (box.end - box.start < 2 || box.maxRange === 0) continue;
      const score = box.maxRange * 1_000_000 + Math.min(999_999, box.totalCount);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;

    const target = boxes[bestIdx]!;
    const axis = target.longestAxis;
    const sub = bins.subarray(target.start, target.end);
    sub.sort((a, b) => {
      const ca = axis === 0 ? binR(a) : axis === 1 ? binG(a) : binB(a);
      const cb = axis === 0 ? binR(b) : axis === 1 ? binG(b) : binB(b);
      return ca - cb;
    });

    const halfCount = target.totalCount / 2;
    let acc = 0;
    let splitOffset = 1;
    for (let i = target.start; i < target.end - 1; i++) {
      acc += counts[bins[i]!]!;
      splitOffset = i - target.start + 1;
      if (acc >= halfCount) break;
    }

    const splitIdx = target.start + splitOffset;
    boxes.splice(
      bestIdx,
      1,
      makeBox(target.start, splitIdx),
      makeBox(splitIdx, target.end)
    );
  }

  colorCount = boxes.length;
  paletteRgb = new Uint8Array(colorCount * 3);
  for (let i = 0; i < colorCount; i++) {
    const box = boxes[i]!;
    let tCount = 0;
    let tR = 0;
    let tG = 0;
    let tB = 0;
    for (let j = box.start; j < box.end; j++) {
      const bin = bins[j]!;
      tCount += counts[bin]!;
      tR += sumR[bin]!;
      tG += sumG[bin]!;
      tB += sumB[bin]!;
    }
    paletteRgb[i * 3] = Math.round(tR / tCount);
    paletteRgb[i * 3 + 1] = Math.round(tG / tCount);
    paletteRgb[i * 3 + 2] = Math.round(tB / tCount);
  }

  const binToPal = new Uint8Array(HIST_SIZE);
  for (let i = 0; i < bins.length; i++) {
    const bin = bins[i]!;
    const c = counts[bin]!;
    const r = sumR[bin]! / c;
    const g = sumG[bin]! / c;
    const b = sumB[bin]! / c;

    let bestPal = 0;
    let bestDist = Infinity;
    for (let p = 0; p < colorCount; p++) {
      const dr = r - paletteRgb[p * 3]!;
      const dg = g - paletteRgb[p * 3 + 1]!;
      const db = b - paletteRgb[p * 3 + 2]!;
      const d = dr * dr + dg * dg + db * db;
      if (d < bestDist) {
        bestDist = d;
        bestPal = p;
      }
    }
    binToPal[bin] = bestPal;
  }

  const pixels = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i++) {
    pixels[i] = binToPal[pixelBins[i]!]!;
  }

  return { pixels, paletteRgb, colorCount };
}

export async function encodeQuantizedPng(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  maxColors: number
): Promise<Uint8Array> {
  const { pixels, paletteRgb } = quantizeRgbaMedianCut(rgba, width, height, maxColors);
  return encodeCleanPng({
    width,
    height,
    colorType: 3,
    pixels,
    paletteRgb,
  });
}

export interface RenderedRgbaFrame {
  width: number;
  height: number;
  rgba: Uint8ClampedArray | Uint8Array;
}

export type OgpEncodeResult =
  | {
      ok: true;
      bytes: Uint8Array;
      width: number;
      height: number;
      colors: number;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Encode OGP preview PNG strictly under 256 KiB following spec 9.4 schedule:
 * 1200x630@256 -> 960x504@256 -> 800x420@256 -> 800x420@128 -> 800x420@64 -> 800x420@32.
 */
export async function encodeOgpPngUnder256KiB(
  renderAtSize: (width: number, height: number) => RenderedRgbaFrame | Promise<RenderedRgbaFrame>
): Promise<OgpEncodeResult> {
  const frameCache = new Map<string, RenderedRgbaFrame>();

  for (const step of OGP_ATTEMPT_SCHEDULE) {
    const key = `${step.width}x${step.height}`;
    let frame = frameCache.get(key);
    if (!frame) {
      frame = await renderAtSize(step.width, step.height);
      frameCache.set(key, frame);
    }

    const bytes = await encodeQuantizedPng(
      frame.rgba,
      frame.width,
      frame.height,
      step.maxColors
    );
    if (bytes.byteLength <= MAX_OGP_PNG_BYTES) {
      const valid = validatePngBytes(bytes, OGP_ALLOWED_DIMENSIONS, MAX_OGP_PNG_BYTES);
      if (valid.ok) {
        return {
          ok: true,
          bytes,
          width: frame.width,
          height: frame.height,
          colors: step.maxColors,
        };
      }
    }
  }

  return {
    ok: false,
    error: "OGP画像を 256 KiB 以下に圧縮できませんでした",
  };
}
