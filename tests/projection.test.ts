import { describe, expect, it } from "vitest";
import {
  buildArcParam,
  buildIllustrationPolylines,
  computeAnchor,
  computeCanisArcAnchor,
  dot3,
  maxAngularDistanceToArc,
  norm3,
  projectDirectionToLogical,
  projectEdgesToLogicalSegments,
  raDecToVec3,
  sampleGreatCircleArc,
  unprojectLogicalToDirection,
  vec3ToRaDec,
} from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  MAX_FLATTENED_VERTICES,
  type Edge,
  type StarID,
  type Vec3,
  type VectorIllustration,
} from "../src/shared/types";
import { validateAnchorData } from "../src/shared/vector-validator";

function hasAnyNaN(v: Vec3): boolean {
  return !Number.isFinite(v[0]) || !Number.isFinite(v[1]) || !Number.isFinite(v[2]);
}

function angularError(a: Vec3, b: Vec3): number {
  return Math.acos(Math.min(1, Math.max(-1, dot3(a, b))));
}

describe("projection math (GEO-01 .. GEO-04)", () => {
  it("preserves a full revolution in an equirectangular illustration", () => {
    const anchor = {
      projection: "equirectangular" as const,
      center: [1, 0, 0] as Vec3,
      basis_u: [0, 1, 0] as Vec3,
      basis_v: [0, 0, 1] as Vec3,
      bounds: { cx: 0, cy: 0, size: 2 * Math.PI },
      scale: 1,
      rotation: 0,
    };
    const result = buildIllustrationPolylines({
      format: "vector-path-v1",
      paths: [{ commands: [["M", 0, 256], ["L", 512, 256]] }],
    }, anchor);
    const line = result.polylines[0]!;
    expect(result.truncated).toBe(false);
    expect(line.length).toBeGreaterThanOrEqual(360);
    expect(dot3(line[0]!, line[Math.floor((line.length - 1) / 2)]!)).toBeLessThan(-0.99);
    for (let i = 1; i < line.length; i++) {
      expect(angularError(line[i - 1]!, line[i]!)).toBeLessThanOrEqual(Math.PI / 180 + 1e-7);
    }
  });
  it("raDecToVec3 handles RA=0/360 boundary and poles accurately", () => {
    const p0 = raDecToVec3(0, 0);
    const p360 = raDecToVec3(360, 0);
    expect(angularError(p0, p360)).toBeLessThan(1e-12);

    const north = raDecToVec3(123, 90);
    expect(Math.hypot(north[0], north[1], north[2] - 1)).toBeLessThan(1e-12);
    expect(vec3ToRaDec(north).dec).toBeCloseTo(90, 6);

    const south = raDecToVec3(45, -90);
    expect(Math.hypot(south[0], south[1], south[2] + 1)).toBeLessThan(1e-12);
  });

  it("round-trip direction error <= 1e-6 rad across aeqd, equirectangular, and canis_arc", () => {
    const map = new Map<StarID, Vec3>([
      ["hip:1", raDecToVec3(80, 10)],
      ["hip:2", raDecToVec3(90, 20)],
      ["hip:3", raDecToVec3(85, -5)],
      ["hip:4", raDecToVec3(260, -10)], // wide constellation (> 150 deg)
    ]);

    // 1. AEQD
    const aeqdAnchor = computeAnchor(
      [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      map
    );
    expect(aeqdAnchor.projection).toBe("aeqd");
    expect(validateAnchorData(aeqdAnchor).ok).toBe(true);

    for (let x = 32; x <= 480; x += 64) {
      for (let y = 32; y <= 480; y += 64) {
        const dir = unprojectLogicalToDirection(x, y, aeqdAnchor);
        expect(hasAnyNaN(dir)).toBe(false);
        const back = projectDirectionToLogical(dir, aeqdAnchor);
        const dir2 = unprojectLogicalToDirection(back.X, back.Y, aeqdAnchor);
        expect(angularError(dir, dir2)).toBeLessThanOrEqual(1e-6);
      }
    }

    // 2. Equirectangular (>150 deg span -> GEO-01)
    const eqAnchor = computeAnchor(
      [
        ["hip:1", "hip:4"],
        ["hip:2", "hip:3"],
      ],
      map
    );
    expect(eqAnchor.projection).toBe("equirectangular");
    expect(validateAnchorData(eqAnchor).ok).toBe(true);

    // Check north pole, equator, south pole Y mapping (128 / 256 / 384)
    const poleN = projectDirectionToLogical(eqAnchor.basis_v, eqAnchor);
    const eqCenter = projectDirectionToLogical(eqAnchor.center, eqAnchor);
    const poleS = projectDirectionToLogical(
      [-eqAnchor.basis_v[0], -eqAnchor.basis_v[1], -eqAnchor.basis_v[2]],
      eqAnchor
    );
    expect(poleN.Y).toBeCloseTo(128, 6);
    expect(eqCenter.Y).toBeCloseTo(256, 6);
    expect(poleS.Y).toBeCloseTo(384, 6);

    for (let x = 16; x <= 496; x += 48) {
      for (let y = 132; y <= 380; y += 31) {
        const dir = unprojectLogicalToDirection(x, y, eqAnchor);
        expect(hasAnyNaN(dir)).toBe(false);
        const back = projectDirectionToLogical(dir, eqAnchor);
        const dir2 = unprojectLogicalToDirection(back.X, back.Y, eqAnchor);
        expect(angularError(dir, dir2)).toBeLessThanOrEqual(1e-6);
      }
    }

    // 3. Canis Minor special (canis_arc)
    const cmiAnchor = computeCanisArcAnchor(["hip:1", "hip:2"], map);
    expect(cmiAnchor.projection).toBe("canis_arc");
    expect(validateAnchorData(cmiAnchor).ok).toBe(true);

    for (let x = 64; x <= 448; x += 64) {
      for (let y = 128; y <= 384; y += 64) {
        const dir = unprojectLogicalToDirection(x, y, cmiAnchor);
        expect(hasAnyNaN(dir)).toBe(false);
        const back = projectDirectionToLogical(dir, cmiAnchor);
        const dir2 = unprojectLogicalToDirection(back.X, back.Y, cmiAnchor);
        expect(angularError(dir, dir2)).toBeLessThanOrEqual(1e-6);
      }
    }
  });

  it("GEO-01: equirectangular seam-crossing arc splits at X=0/512 without crossing center", () => {
    const map = new Map<StarID, Vec3>([
      ["hip:1", [1, 0, 0]],
      ["hip:2", [-0.98, -0.198997487421324, 0]], // near -pi/pi seam relative to center [1,0,0]
      ["hip:3", [-0.98, 0.198997487421324, 0]],
      ["hip:4", [0, 0, 1]],
    ]);
    const anchor = computeAnchor(
      [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
        ["hip:3", "hip:4"],
      ],
      map
    );
    expect(anchor.projection).toBe("equirectangular");
    const { segments } = projectEdgesToLogicalSegments(
      [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      map,
      anchor
    );
    for (const seg of segments) {
      expect(Math.abs(seg.x2 - seg.x1)).toBeLessThan(100);
    }
  });

  it("GEO-02: Canis Minor handles antipodal, near-antipodal, same-direction, <0.25deg, and poles", () => {
    const pairs: Array<[Vec3, Vec3, boolean]> = [
      [raDecToVec3(0, 10), raDecToVec3(180, -10), true], // exact antipodal
      [raDecToVec3(0, 10), raDecToVec3(179.999999, -10), true], // near-antipodal
      [raDecToVec3(45, 30), raDecToVec3(45, 30), false], // exact same direction
      [raDecToVec3(45, 30), raDecToVec3(45.05, 30), false], // < 0.25 deg
      [[0, 0, 1], [0, 0, -1], true], // poles antipodal
      [raDecToVec3(10, 20), raDecToVec3(25, 22), true], // normal (>= 0.25 deg)
    ];

    for (const [va, vb, checkExactEndpoints] of pairs) {
      const map = new Map<StarID, Vec3>([
        ["hip:10", va],
        ["hip:20", vb],
      ]);
      const anchor = computeCanisArcAnchor(["hip:10", "hip:20"], map);
      expect(validateAnchorData(anchor).ok).toBe(true);
      expect(hasAnyNaN(anchor.center)).toBe(false);
      expect(hasAnyNaN(anchor.basis_u)).toBe(false);
      expect(hasAnyNaN(anchor.basis_v)).toBe(false);
      expect(norm3(anchor.center)).toBeCloseTo(1, 6);

      if (checkExactEndpoints) {
        const pLeft = unprojectLogicalToDirection(128, 256, anchor);
        const pRight = unprojectLogicalToDirection(384, 256, anchor);
        expect(angularError(pLeft, va)).toBeLessThan(1e-6);
        expect(angularError(pRight, vb)).toBeLessThan(1e-6);
      }

      const flattened = buildIllustrationPolylines(CANIS_MINOR_ILLUSTRATION, anchor);
      expect(flattened.polylines.length).toBeGreaterThan(0);
      for (const pl of flattened.polylines) {
        for (const p of pl) {
          expect(hasAnyNaN(p)).toBe(false);
        }
      }
    }
  });

  it("GEO-03: 4x scale and rotation clip out-of-domain geometry cleanly and enforce 8192 vertex cap", () => {
    const map = new Map<StarID, Vec3>([
      ["hip:1", raDecToVec3(0, 0)],
      ["hip:2", raDecToVec3(120, 0)],
      ["hip:3", raDecToVec3(60, 45)],
    ]);
    const anchor = computeAnchor(
      [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      map
    );
    anchor.scale = 4.0;
    anchor.rotation = Math.PI / 3;

    const denseIllus: VectorIllustration = {
      format: "vector-path-v1",
      paths: Array.from({ length: 24 }, (_, idx) => ({
        commands: [
          ["M", 0, (idx * 20) % 512],
          ["Q", 256, 0, 512, 512],
          ["L", 0, 512],
          ["Z"],
        ] as VectorIllustration["paths"][number]["commands"],
      })),
    };

    const res = buildIllustrationPolylines(denseIllus, anchor);
    expect(res.totalVertices).toBeLessThanOrEqual(MAX_FLATTENED_VERTICES);
    for (const pl of res.polylines) {
      for (const p of pl) {
        expect(hasAnyNaN(p)).toBe(false);
        expect(norm3(p)).toBeCloseTo(1, 5);
      }
    }
  });

  it("GEO-04: analytical maxAngularDistanceToArc matches dense sampling without NaN", () => {
    const testCases: Array<[Vec3, Vec3, Vec3]> = [
      [raDecToVec3(10, 20), raDecToVec3(75, -15), raDecToVec3(40, 50)],
      [raDecToVec3(0, 0), raDecToVec3(180, 0), raDecToVec3(90, 45)], // antipodal
      [raDecToVec3(30, -40), raDecToVec3(30, -40), raDecToVec3(10, 10)], // same direction
    ];

    for (const [a, b, q] of testCases) {
      const arc = buildArcParam(a, b);
      const analytical = maxAngularDistanceToArc(q, arc);
      expect(Number.isFinite(analytical)).toBe(true);

      const sampled = sampleGreatCircleArc(a, b);
      let sampledMax = 0;
      for (const p of sampled) {
        const ang = angularError(q, p);
        if (ang > sampledMax) sampledMax = ang;
      }
      expect(Math.abs(analytical - sampledMax)).toBeLessThan(0.01);
    }
  });
});
