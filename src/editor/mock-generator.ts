import { projectEdgesToLogicalSegments } from "../shared/projection";
import type { AnchorData, Edge, GenerationOutput, StarID, Vec3, VectorCommand, VectorPath } from "../shared/types";
import { validateGenerationOutput } from "../shared/vector-validator";

const MOCK_MOTIFS: Array<{ name: string; motif: string }> = [
  { name: "夜風の帆船座", motif: "静かな夜の星海を渡る小さな帆船" },
  { name: "星時計の鳥座", motif: "翼を広げて時を告げる幻想の鳥" },
  { name: "銀のランタン座", motif: "夜空を照らす星明かりのランタン" },
  { name: "眠るきつね座", motif: "体を丸めて眠っている狐" },
  { name: "星屑のコンパス座", motif: "方角を指し示す古い天体コンパス" },
];

function clampInt(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 512 ? 512 : r;
}

/**
 * Local Phase 2 fallback generator for unknown shapes before Phase 3 Workers AI integration.
 * Strictly passes Vector Validator so spatial placement and overlay features can be exercised end-to-end.
 */
export function generateMockConstellation(
  edges: readonly Edge[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  anchor: AnchorData,
  seedCounter: number
): GenerationOutput {
  const template = MOCK_MOTIFS[seedCounter % MOCK_MOTIFS.length]!;
  const projected = projectEdgesToLogicalSegments(edges, starVecMap, anchor);

  let minX = 512;
  let maxX = 0;
  let minY = 512;
  let maxY = 0;
  for (const s of projected.stars) {
    if (s.X < minX) minX = s.X;
    if (s.X > maxX) maxX = s.X;
    if (s.Y < minY) minY = s.Y;
    if (s.Y > maxY) maxY = s.Y;
  }

  if (projected.stars.length === 0) {
    minX = 128;
    maxX = 384;
    minY = 128;
    maxY = 384;
  }

  const cx = clampInt((minX + maxX) / 2);
  const cy = clampInt((minY + maxY) / 2);
  const rx = Math.max(36, Math.min(180, Math.round((maxX - minX) * 0.62)));
  const ry = Math.max(36, Math.min(180, Math.round((maxY - minY) * 0.62)));

  const paths: VectorPath[] = [];

  // Outer stylized celestial crest frame
  paths.push({
    commands: [
      ["M", cx, clampInt(cy - ry)],
      ["Q", clampInt(cx + rx), clampInt(cy - ry * 0.6), clampInt(cx + rx), cy],
      ["Q", clampInt(cx + rx), clampInt(cy + ry * 0.6), cx, clampInt(cy + ry)],
      ["Q", clampInt(cx - rx), clampInt(cy + ry * 0.6), clampInt(cx - rx), cy],
      ["Q", clampInt(cx - rx), clampInt(cy - ry * 0.6), cx, clampInt(cy - ry)],
      ["Z"],
    ],
  });

  // Curved inner decorative motif arcs connecting up to 8 projected star points
  const pts = projected.stars.slice(0, 8);
  if (pts.length >= 2) {
    const cmds: VectorCommand[] = [["M", clampInt(pts[0]!.X), clampInt(pts[0]!.Y)]];
    for (let i = 1; i < pts.length; i++) {
      const prev = pts[i - 1]!;
      const cur = pts[i]!;
      const px = clampInt(prev.X);
      const py = clampInt(prev.Y);
      const nx = clampInt(cur.X);
      const ny = clampInt(cur.Y);
      if (px === nx && py === ny) continue;
      const mx = clampInt((px + nx) / 2 + (ny - py) * 0.22);
      const my = clampInt((py + ny) / 2 - (nx - px) * 0.22);
      cmds.push(["Q", mx, my, nx, ny]);
    }
    if (cmds.length >= 2) {
      paths.push({ commands: cmds });
    }
  }

  // Two subtle wing/crest accents around center
  paths.push({
    commands: [
      ["M", clampInt(cx - rx * 0.55), cy],
      ["Q", cx, clampInt(cy - ry * 0.45), clampInt(cx + rx * 0.55), cy],
    ],
  });
  paths.push({
    commands: [
      ["M", cx, clampInt(cy - ry * 0.45)],
      ["L", cx, clampInt(cy + ry * 0.45)],
    ],
  });

  const candidate: GenerationOutput = {
    name: template.name,
    motif: template.motif,
    illustration: {
      format: "vector-path-v1",
      paths,
    },
  };

  const validated = validateGenerationOutput(candidate);
  if (!validated.ok || !validated.value) {
    throw new Error(`Mock generator produced invalid output: ${validated.error}`);
  }
  return validated.value;
}
