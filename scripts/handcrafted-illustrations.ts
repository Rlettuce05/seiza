import type { VectorCommand, VectorIllustration, VectorPath } from "../src/shared/types";

export interface ProjectedStar2D {
  id: string;
  X: number;
  Y: number;
}

export interface ProjectedSeg2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

function clampCoord(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 512 ? 512 : r;
}

function pt(x: number, y: number): [number, number] {
  return [clampCoord(x), clampCoord(y)];
}

/**
 * Helper to create a path offset/scaled around the bounding box of projected stars
 * so handcrafted silhouettes sit naturally over the constellation's actual projection.
 */
function buildFrameTransform(stars: ProjectedStar2D[]) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const s of stars) {
    if (s.X < minX) minX = s.X;
    if (s.X > maxX) maxX = s.X;
    if (s.Y < minY) minY = s.Y;
    if (s.Y > maxY) maxY = s.Y;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const w = Math.max(120, maxX - minX);
  const h = Math.max(120, maxY - minY);
  const scale = Math.min(w, h) / 300;
  // Map normalized artwork coordinates [-180, 180] around center (cx, cy)
  return (nx: number, ny: number): [number, number] =>
    pt(cx + nx * scale, cy + ny * scale);
}

function buildArtworkFromNormalizedPaths(
  stars: ProjectedStar2D[],
  normPaths: Array<Array<["M", number, number] | ["L", number, number] | ["Q", number, number, number, number] | ["Z"]>>
): VectorIllustration {
  const map = buildFrameTransform(stars);
  const paths: VectorPath[] = [];
  for (const np of normPaths) {
    const commands: VectorCommand[] = [];
    for (const cmd of np) {
      if (cmd[0] === "M") {
        const [x, y] = map(cmd[1], cmd[2]);
        commands.push(["M", x, y]);
      } else if (cmd[0] === "L") {
        const [x, y] = map(cmd[1], cmd[2]);
        commands.push(["L", x, y]);
      } else if (cmd[0] === "Q") {
        const [cx, cy] = map(cmd[1], cmd[2]);
        const [x, y] = map(cmd[3], cmd[4]);
        commands.push(["Q", cx, cy, x, y]);
      } else {
        commands.push(["Z"]);
      }
    }
    paths.push({ commands });
  }
  return { format: "vector-path-v1", paths };
}

const HANDCRAFTED_TEMPLATES: Record<
  string,
  Array<Array<["M", number, number] | ["L", number, number] | ["Q", number, number, number, number] | ["Z"]>>
> = {
  // Orion: hunter torso, raised club/bow arm, shield arc, belt, legs
  Ori: [
    [["M", -35, -135], ["Q", 0, -165, 35, -135], ["Q", 45, -100, 20, -85], ["L", -20, -85], ["Q", -45, -100, -35, -135], ["Z"]],
    [["M", -55, -75], ["L", 55, -75], ["L", 40, 20], ["L", -40, 20], ["Z"]],
    [["M", -55, -75], ["L", -125, -120], ["L", -145, -175]],
    [["M", 55, -75], ["Q", 130, -90, 145, -20], ["Q", 135, 35, 85, 45]],
    [["M", -45, -10], ["L", 45, -10]],
    [["M", -30, 20], ["L", -65, 135], ["L", -90, 165]],
    [["M", 30, 20], ["L", 65, 135], ["L", 90, 165]],
  ],
  // Ursa Major: bear silhouette + Dipper emphasis
  UMa: [
    [["M", -150, -30], ["Q", -115, -80, -45, -70], ["Q", 20, -90, 85, -55], ["Q", 145, -45, 165, -75]],
    [["M", -150, -30], ["L", -175, -5], ["L", -145, 25], ["L", -105, 20]],
    [["M", -105, 20], ["L", -115, 105], ["L", -85, 105], ["L", -70, 35]],
    [["M", -70, 35], ["Q", 0, 45, 55, 30]],
    [["M", 55, 30], ["L", 45, 105], ["L", 75, 105], ["L", 95, 25]],
    [["M", 95, 25], ["Q", 135, 5, 165, -75]],
  ],
  // Ursa Minor: little bear following polaris tail
  UMi: [
    [["M", -155, -50], ["Q", -95, -90, -25, -55], ["Q", 45, -30, 115, -55], ["L", 165, -85]],
    [["M", -155, -50], ["L", -175, -25], ["L", -145, -5], ["L", -110, -10]],
    [["M", -110, -10], ["L", -115, 55], ["L", -85, 55], ["L", -75, 10]],
    [["M", -75, 10], ["Q", -10, 25, 55, 15]],
    [["M", 55, 15], ["L", 45, 65], ["L", 75, 65], ["L", 95, 5]],
  ],
  // Cassiopeia: throne & crown
  Cas: [
    [["M", -135, 45], ["L", -105, -75], ["L", -35, -25], ["L", 0, -95], ["L", 35, -25], ["L", 105, -75], ["L", 135, 45], ["Z"]],
    [["M", -120, 65], ["L", 120, 65], ["L", 110, 115], ["L", -110, 115], ["Z"]],
    [["M", -70, -110], ["L", 0, -145], ["L", 70, -110]],
  ],
  // Cygnus: swan wings & long neck
  Cyg: [
    [["M", 0, -165], ["Q", 15, -90, 0, -20], ["Q", -15, 55, 0, 145]],
    [["M", 0, -165], ["L", -20, -155]],
    [["M", -10, -35], ["Q", -115, -75, -165, 10], ["Q", -100, 35, -10, 15]],
    [["M", 10, -35], ["Q", 115, -75, 165, 10], ["Q", 100, 35, 10, 15]],
    [["M", -25, 115], ["L", 0, 155], ["L", 25, 115]],
  ],
  // Scorpius: pincers, curved body, stinger tail
  Sco: [
    [["M", -125, -120], ["Q", -165, -75, -120, -35], ["Q", -85, -15, -45, -35]],
    [["M", -125, -120], ["Q", -85, -145, -55, -100]],
    [["M", -45, -35], ["Q", 15, -55, 55, 5], ["Q", 95, 65, 65, 130], ["Q", 20, 165, -25, 135], ["Q", -45, 110, -10, 85]],
    [["M", -10, 85], ["L", 10, 65]],
    [["M", -65, -60], ["L", -30, -85], ["L", -15, -55]],
  ],
  // Leo: lion mane, back, sickle head, tail
  Leo: [
    [["M", -120, -45], ["Q", -150, -105, -95, -140], ["Q", -40, -155, -20, -100], ["Q", -5, -55, -55, -35], ["Z"]],
    [["M", -55, -35], ["Q", 30, -60, 110, -30], ["Q", 155, -5, 140, 45]],
    [["M", -120, -45], ["L", -145, -10], ["L", -110, 15], ["L", -95, 115], ["L", -65, 115], ["L", -60, 35]],
    [["M", -60, 35], ["Q", 25, 45, 85, 30], ["L", 105, 115], ["L", 135, 115], ["L", 135, 35]],
    [["M", 125, -25], ["Q", 170, -70, 165, -110]],
  ],
  // Gemini: twin figures side by side
  Gem: [
    [["M", -75, -115], ["Q", -55, -145, -35, -115], ["Q", -35, -85, -75, -85], ["Z"]],
    [["M", 35, -115], ["Q", 55, -145, 75, -115], ["Q", 75, -85, 35, -85], ["Z"]],
    [["M", -55, -85], ["L", -55, 45], ["L", -90, 135]],
    [["M", -55, 45], ["L", -25, 135]],
    [["M", 55, -85], ["L", 55, 45], ["L", 25, 135]],
    [["M", 55, 45], ["L", 90, 135]],
    [["M", -95, -45], ["L", 95, -45]],
  ],
  // Taurus: bull horns and charging head
  Tau: [
    [["M", -145, -135], ["Q", -95, -55, -35, -35]],
    [["M", 145, -135], ["Q", 95, -55, 35, -35]],
    [["M", -55, -45], ["L", 55, -45], ["L", 35, 65], ["L", 0, 95], ["L", -35, 65], ["Z"]],
    [["M", -35, 65], ["Q", -95, 95, -135, 145]],
    [["M", 35, 65], ["Q", 95, 95, 135, 145]],
  ],
  // Canis Major: bounding hound
  CMa: [
    [["M", -115, -65], ["L", -150, -35], ["L", -125, -10], ["L", -75, -15]],
    [["M", -115, -65], ["Q", -95, -105, -70, -75], ["Q", -15, -50, 75, -25], ["Q", 130, -45, 160, -80]],
    [["M", -75, -15], ["L", -95, 95], ["L", -65, 105], ["L", -35, 25]],
    [["M", -35, 25], ["Q", 20, 35, 65, 20]],
    [["M", 65, 20], ["L", 95, 105], ["L", 125, 100], ["L", 85, -10]],
  ],
  // Lyra: classical lyre frame and strings
  Lyr: [
    [["M", -85, -110], ["Q", -115, 0, -55, 95], ["L", 55, 95], ["Q", 115, 0, 85, -110]],
    [["M", -100, -110], ["L", 100, -110]],
    [["M", -45, -110], ["L", -30, 95]],
    [["M", 0, -110], ["L", 0, 95]],
    [["M", 45, -110], ["L", 30, 95]],
    [["M", -65, 95], ["L", 65, 95], ["L", 45, 130], ["L", -45, 130], ["Z"]],
  ],
  // Aquila: soaring eagle
  Aql: [
    [["M", 0, -125], ["L", -20, -155], ["L", 15, -145], ["L", 25, -95], ["L", 0, 125], ["L", -25, -95], ["Z"]],
    [["M", -15, -55], ["Q", -110, -115, -165, -25], ["Q", -105, 5, -15, 10]],
    [["M", 15, -55], ["Q", 110, -115, 165, -25], ["Q", 105, 5, 15, 10]],
    [["M", -35, 115], ["L", 0, 160], ["L", 35, 115]],
  ],
  // Pegasus: winged horse square + neck + wings
  Peg: [
    [["M", -75, -65], ["L", 75, -65], ["L", 75, 75], ["L", -75, 75], ["Z"]],
    [["M", -75, -65], ["Q", -125, -120, -155, -145], ["L", -170, -115], ["L", -120, -85]],
    [["M", 15, -65], ["Q", 75, -155, 160, -130], ["Q", 125, -55, 75, -25]],
    [["M", -75, 75], ["L", -115, 150]],
    [["M", 75, 75], ["L", 125, 145]],
  ],
  // Andromeda: chained maiden flowing dress & arms
  And: [
    [["M", 0, -145], ["Q", 25, -145, 25, -115], ["Q", 0, -90, -25, -115], ["Q", -25, -145, 0, -145], ["Z"]],
    [["M", -135, -75], ["L", 135, -75]],
    [["M", -30, -85], ["L", 30, -85], ["L", 65, 130], ["L", -65, 130], ["Z"]],
    [["M", -145, -65], ["Q", -145, -35, -125, -35]],
    [["M", 145, -65], ["Q", 145, -35, 125, -35]],
  ],
  // Crux: ornate southern cross
  Cru: [
    [["M", 0, -155], ["L", 0, 155]],
    [["M", -125, -25], ["L", 125, -25]],
    [["M", -25, -145], ["Q", 0, -170, 25, -145]],
    [["M", -25, 145], ["Q", 0, 170, 25, 145]],
    [["M", -115, -50], ["Q", -140, -25, -115, 0]],
    [["M", 115, -50], ["Q", 140, -25, 115, 0]],
    [["M", -35, -25], ["L", 0, -60], ["L", 35, -25], ["L", 0, 10], ["Z"]],
  ],
};

/**
 * Generate a clean vector-path-v1 illustration for an existing constellation.
 * Uses handcrafted artwork for 15 major constellations and builds an ornamental,
 * geometry-aware contour envelope around projected segments for the remaining constellations.
 */
export function buildExistingIllustration(
  abbr: string,
  stars: ProjectedStar2D[],
  segments: ProjectedSeg2D[]
): VectorIllustration {
  const template = HANDCRAFTED_TEMPLATES[abbr];
  if (template && stars.length > 0) {
    return buildArtworkFromNormalizedPaths(stars, template);
  }

  // Fallback procedural clean contour around the projected constellation
  const paths: VectorPath[] = [];
  if (stars.length === 0) {
    return {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 128, 256], ["L", 384, 256]] }],
    };
  }

  // Compute centroid and bounding box
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let sumX = 0;
  let sumY = 0;
  for (const s of stars) {
    if (s.X < minX) minX = s.X;
    if (s.X > maxX) maxX = s.X;
    if (s.Y < minY) minY = s.Y;
    if (s.Y > maxY) maxY = s.Y;
    sumX += s.X;
    sumY += s.Y;
  }
  const cx = sumX / stars.length;
  const cy = sumY / stars.length;

  // Build convex hull of star points (Andrew's monotone chain)
  const sorted = [...stars]
    .map((s) => pt(s.X, s.Y))
    .sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));

  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: Array<[number, number]> = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<[number, number]> = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));

  // Expand hull outward from centroid by ~22 px to frame the constellation cleanly
  const expandedHull: Array<[number, number]> = [];
  for (const [hx, hy] of hull) {
    const dx = hx - cx;
    const dy = hy - cy;
    const d = Math.hypot(dx, dy);
    if (d > 1) {
      expandedHull.push(pt(hx + (dx / d) * 24, hy + (dy / d) * 24));
    } else {
      expandedHull.push(pt(hx, hy));
    }
  }

  // Deduplicate adjacent identical points
  const cleanHull: Array<[number, number]> = [];
  for (const p of expandedHull) {
    const prev = cleanHull[cleanHull.length - 1];
    if (!prev || prev[0] !== p[0] || prev[1] !== p[1]) {
      cleanHull.push(p);
    }
  }

  if (cleanHull.length >= 3) {
    const cmds: VectorCommand[] = [["M", cleanHull[0]![0], cleanHull[0]![1]]];
    const limit = Math.min(cleanHull.length, 20);
    for (let i = 1; i < limit; i++) {
      const p0 = cleanHull[i - 1]!;
      const p1 = cleanHull[i]!;
      const mx = clampCoord((p0[0] + p1[0]) / 2 + ((p1[1] - p0[1]) * 0.08));
      const my = clampCoord((p0[1] + p1[1]) / 2 - ((p1[0] - p0[0]) * 0.08));
      cmds.push(["Q", mx, my, p1[0], p1[1]]);
    }
    cmds.push(["Z"]);
    paths.push({ commands: cmds });
  } else {
    const rx = Math.max(40, (maxX - minX) / 2 + 24);
    const ry = Math.max(40, (maxY - minY) / 2 + 24);
    const pTop = pt(cx, cy - ry);
    const pRight = pt(cx + rx, cy);
    const pBot = pt(cx, cy + ry);
    const pLeft = pt(cx - rx, cy);
    paths.push({
      commands: [
        ["M", pTop[0], pTop[1]],
        ["Q", clampCoord(cx + rx), clampCoord(cy - ry), pRight[0], pRight[1]],
        ["Q", clampCoord(cx + rx), clampCoord(cy + ry), pBot[0], pBot[1]],
        ["Q", clampCoord(cx - rx), clampCoord(cy + ry), pLeft[0], pLeft[1]],
        ["Q", clampCoord(cx - rx), clampCoord(cy - ry), pTop[0], pTop[1]],
        ["Z"],
      ],
    });
  }

  // Add subtle cross-ribbing arcs along longest edges (staying under command caps)
  const seenSeg = new Set<string>();
  const uniqueSegs: ProjectedSeg2D[] = [];
  for (const seg of segments) {
    const a = pt(seg.x1, seg.y1);
    const b = pt(seg.x2, seg.y2);
    if (a[0] === b[0] && a[1] === b[1]) continue;
    const key = a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])
      ? `${a[0]},${a[1]}|${b[0]},${b[1]}`
      : `${b[0]},${b[1]}|${a[0]},${a[1]}`;
    if (seenSeg.has(key)) continue;
    seenSeg.add(key);
    uniqueSegs.push({ x1: a[0], y1: a[1], x2: b[0], y2: b[1] });
  }

  // Sort by length descending and draw up to 8 curved accent ribs
  uniqueSegs.sort((s1, s2) => {
    const l1 = Math.hypot(s1.x2 - s1.x1, s1.y2 - s1.y1);
    const l2 = Math.hypot(s2.x2 - s2.x1, s2.y2 - s2.y1);
    return l2 - l1;
  });

  for (let i = 0; i < Math.min(8, uniqueSegs.length); i++) {
    const s = uniqueSegs[i]!;
    const a = pt(s.x1, s.y1);
    const b = pt(s.x2, s.y2);
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    if (len < 12) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const offset = Math.min(22, len * 0.25);
    const qx = clampCoord((a[0] + b[0]) / 2 + nx * offset);
    const qy = clampCoord((a[1] + b[1]) / 2 + ny * offset);
    paths.push({
      commands: [
        ["M", a[0], a[1]],
        ["Q", qx, qy, b[0], b[1]],
      ],
    });
  }

  return { format: "vector-path-v1", paths };
}
