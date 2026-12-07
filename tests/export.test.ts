import { describe, expect, it } from "vitest";
import { buildPostText, buildSnsShareUrls, buildTopUrl, formatRaDec } from "../src/export/share-text";
import { computeExportChartViewport } from "../src/export/star-chart-renderer";
import { computeAnchor, computeCanisArcAnchor, raDecToVec3 } from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ConstellationRecord,
  type StarID,
  type Vec3,
} from "../src/shared/types";

describe("Export helpers and SNS sharing", () => {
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

  it("formats post text with top URL only, RA/Dec, and SNS share URLs", () => {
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
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };

    const topUrl = buildTopUrl("https://hoshimusubi.example/");
    expect(topUrl).toBe("https://hoshimusubi.example/");

    const postText = buildPostText(rec, "https://hoshimusubi.example");
    expect(postText).toBe(
      "星を繋いだら「こいぬ座」になりました。\n\n#星むすび\nhttps://hoshimusubi.example/"
    );
    expect(formatRaDec([1, 0, 0])).toBe("赤経 00h 00m / 赤緯 +0.0°");

    const sns = buildSnsShareUrls(postText, topUrl);

    const xUrl = new URL(sns.x);
    expect(xUrl.origin + xUrl.pathname).toBe("https://x.com/intent/post");
    expect(xUrl.searchParams.get("text")).toBe(postText);

    const threadsUrl = new URL(sns.threads);
    expect(threadsUrl.origin + threadsUrl.pathname).toBe("https://www.threads.net/intent/post");
    expect(threadsUrl.searchParams.get("text")).toBe(postText);

    const fbUrl = new URL(sns.facebook);
    expect(fbUrl.origin + fbUrl.pathname).toBe("https://www.facebook.com/sharer/sharer.php");
    expect(fbUrl.searchParams.get("u")).toBe(topUrl);
    expect(fbUrl.searchParams.get("quote")).toBe(postText);
  });
});
