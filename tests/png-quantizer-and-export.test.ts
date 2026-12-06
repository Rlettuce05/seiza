import { describe, expect, it } from "vitest";
import { buildPostText, buildShareUrl, buildSnsShareUrls, formatRaDec } from "../src/export/share-text";
import { computeExportChartViewport } from "../src/export/star-chart-renderer";
import {
  encodeOgpPngUnder256KiB,
  encodeQuantizedPng,
  MAX_OGP_PNG_BYTES,
  OGP_ALLOWED_DIMENSIONS,
  quantizeRgbaMedianCut,
} from "../src/shared/png-quantizer";
import { validatePngBytes } from "../src/shared/png-validator";
import { computeAnchor, computeCanisArcAnchor, raDecToVec3 } from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ConstellationRecord,
  type StarID,
  type Vec3,
} from "../src/shared/types";

function makeStarChartRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    rgba[i * 4] = 8;
    rgba[i * 4 + 1] = 15;
    rgba[i * 4 + 2] = 32;
    rgba[i * 4 + 3] = 255;
  }
  // Add bright stars and colored lines
  for (let y = 40; y < height - 40; y += 37) {
    for (let x = 40; x < width - 40; x += 53) {
      const idx = (y * width + x) * 4;
      rgba[idx] = 232;
      rgba[idx + 1] = 216;
      rgba[idx + 2] = 168;
    }
  }
  return rgba;
}

function makeNoisyRgba(width: number, height: number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  let seed = 0x12345678;
  for (let i = 0; i < width * height; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    rgba[i * 4] = (seed >>> 24) & 0xff;
    rgba[i * 4 + 1] = (seed >>> 16) & 0xff;
    rgba[i * 4 + 2] = (seed >>> 8) & 0xff;
    rgba[i * 4 + 3] = 255;
  }
  return rgba;
}

describe("Median-cut PNG quantizer, OGP compression, and export helpers", () => {
  it("quantizes RGBA via median-cut and produces valid indexed PNG", async () => {
    const w = 120;
    const h = 80;
    const rgba = makeNoisyRgba(w, h);
    const q = quantizeRgbaMedianCut(rgba, w, h, 32);
    expect(q.colorCount).toBeLessThanOrEqual(32);
    expect(q.paletteRgb.length).toBe(q.colorCount * 3);
    expect(q.pixels.length).toBe(w * h);

    const png = await encodeQuantizedPng(rgba, w, h, 32);
    expect(validatePngBytes(png, [[w, h]], 1024 * 1024).ok).toBe(true);
  });

  it("compresses OGP star chart PNG under 256 KiB and falls back on high-entropy images", async () => {
    const chartRes = await encodeOgpPngUnder256KiB((w, h) => ({
      width: w,
      height: h,
      rgba: makeStarChartRgba(w, h),
    }));
    expect(chartRes.ok).toBe(true);
    if (chartRes.ok) {
      expect(chartRes.width).toBe(1200);
      expect(chartRes.height).toBe(630);
      expect(chartRes.bytes.byteLength).toBeLessThanOrEqual(MAX_OGP_PNG_BYTES);
      expect(
        validatePngBytes(chartRes.bytes, OGP_ALLOWED_DIMENSIONS, MAX_OGP_PNG_BYTES).ok
      ).toBe(true);
    }

    // High-entropy noise exceeds 256 KiB at 1200x630@256 and falls back down to <= 256 KiB
    const noisyRes = await encodeOgpPngUnder256KiB((w, h) => ({
      width: w,
      height: h,
      rgba: makeNoisyRgba(w, h),
    }));
    expect(noisyRes.ok).toBe(true);
    if (noisyRes.ok) {
      expect(noisyRes.bytes.byteLength).toBeLessThanOrEqual(MAX_OGP_PNG_BYTES);
      expect(
        validatePngBytes(noisyRes.bytes, OGP_ALLOWED_DIMENSIONS, MAX_OGP_PNG_BYTES).ok
      ).toBe(true);
    }
  });

  it("recomputes export chart viewport for aeqd (with scale), equirectangular, and canis_arc", () => {
    const starVecMap = new Map<StarID, Vec3>([
      ["hip:1", raDecToVec3(80, 10)],
      ["hip:2", raDecToVec3(90, 20)],
      ["hip:3", raDecToVec3(85, -5)],
      ["hip:4", raDecToVec3(260, -10)],
    ]);

    const aeqdAnchor = computeAnchor(
      [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      starVecMap
    );
    const baseRec: ConstellationRecord = {
      id: "01JEB8X9K2M4N6P8Q0R2S4T6V8",
      name: "眠るきつね座",
      motif: "体を丸めて眠っている狐",
      type: "generated",
      stars: ["hip:1", "hip:2", "hip:3"],
      edges: [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      illustration: CANIS_MINOR_ILLUSTRATION,
      anchor: aeqdAnchor,
      visible: true,
      created_at: "2026-12-06T03:00:00.000Z",
      parent_share_id: null,
      source_share_id: null,
      share_state: "PRIVATE",
      share_id: null,
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };

    const vp1 = computeExportChartViewport(baseRec, starVecMap);
    expect(vp1.isEquirectangular).toBe(false);
    const scaledRec: ConstellationRecord = {
      ...baseRec,
      anchor: { ...aeqdAnchor, scale: 2.5, rotation: 0.4 },
    };
    const vpScaled = computeExportChartViewport(scaledRec, starVecMap);
    expect(vpScaled.maxX - vpScaled.minX).toBeGreaterThan(vp1.maxX - vp1.minX);

    const eqAnchor = computeAnchor(
      [
        ["hip:1", "hip:4"],
        ["hip:2", "hip:3"],
      ],
      starVecMap
    );
    const vpEq = computeExportChartViewport({ ...baseRec, anchor: eqAnchor }, starVecMap);
    expect(vpEq).toEqual({
      minX: 0,
      maxX: 512,
      minY: 128,
      maxY: 384,
      isEquirectangular: true,
    });

    const cmiAnchor = computeCanisArcAnchor(["hip:1", "hip:2"], starVecMap);
    const vpCmi = computeExportChartViewport(
      { ...baseRec, type: "canis_minor", edges: [["hip:1", "hip:2"]], anchor: cmiAnchor },
      starVecMap
    );
    expect(vpCmi.isEquirectangular).toBe(false);
    expect(Number.isFinite(vpCmi.minX)).toBe(true);
  });

  it("formats post text, share URL, and RA/Dec accurately", () => {
    const rec: ConstellationRecord = {
      id: "01JEB8X9K2M4N6P8Q0R2S4T6V8",
      name: "こいぬ座",
      motif: "小さな犬",
      type: "canis_minor",
      stars: ["hip:1", "hip:2"],
      edges: [["hip:1", "hip:2"]],
      illustration: CANIS_MINOR_ILLUSTRATION,
      anchor: {
        projection: "canis_arc",
        center: [1, 0, 0],
        basis_u: [0, 1, 0],
        basis_v: [0, 0, 1],
        bounds: { cx: 0, cy: 0, size: 0.5 },
        scale: 1,
        rotation: 0,
      },
      visible: true,
      created_at: "2026-12-06T03:00:00.000Z",
      parent_share_id: null,
      source_share_id: null,
      share_state: "PRIVATE",
      share_id: null,
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };

    expect(buildShareUrl(rec, "https://hoshimusubi.example/")).toBe(
      "https://hoshimusubi.example/"
    );
    expect(buildPostText(rec, "https://hoshimusubi.example")).toBe(
      "星を繋いだら「こいぬ座」になりました。\n\n#星むすび\nhttps://hoshimusubi.example/"
    );

    const pubRec: ConstellationRecord = {
      ...rec,
      share_state: "PUBLISHED",
      share_id: "AAAAAAAAAAAAAAAAAAAAAQ",
    };
    expect(buildShareUrl(pubRec, "https://hoshimusubi.example")).toBe(
      "https://hoshimusubi.example/s/AAAAAAAAAAAAAAAAAAAAAQ"
    );
    expect(formatRaDec([1, 0, 0])).toBe("赤経 00h 00m / 赤緯 +0.0°");

    const postText = buildPostText(pubRec, "https://hoshimusubi.example");
    const shareUrl = buildShareUrl(pubRec, "https://hoshimusubi.example");
    const sns = buildSnsShareUrls(postText, shareUrl);

    const xUrl = new URL(sns.x);
    expect(xUrl.origin + xUrl.pathname).toBe("https://x.com/intent/post");
    expect(xUrl.searchParams.get("text")).toBe(postText);

    const threadsUrl = new URL(sns.threads);
    expect(threadsUrl.origin + threadsUrl.pathname).toBe("https://www.threads.net/intent/post");
    expect(threadsUrl.searchParams.get("text")).toBe(postText);

    const fbUrl = new URL(sns.facebook);
    expect(fbUrl.origin + fbUrl.pathname).toBe("https://www.facebook.com/sharer/sharer.php");
    expect(fbUrl.searchParams.get("u")).toBe(shareUrl);
    expect(fbUrl.searchParams.get("quote")).toBe(postText);
  });
});
