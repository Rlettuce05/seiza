import constellationsRaw from "../public/data/constellations.v1.json";
import existingIllustrationsRaw from "../public/data/existing-illustrations.v1.json";
import { canonicalizeJson } from "../src/shared/canonical-json";
import { ConstellationIndex } from "../src/shared/constellation-matcher";
import { computeCanisArcAnchor, raDecToVec3 } from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  CANIS_MINOR_MOTIF,
  CANIS_MINOR_NAME,
  type AnchorData,
  type ConstellationType,
  type Edge,
  type ExistingConstellationDef,
  type ExistingIllustrationEntry,
  type StarID,
  type Vec3,
  type VectorIllustration,
} from "../src/shared/types";
import starIndexRaw from "./catalog-star-index.json";

interface CachedCatalog {
  starCoords: Map<StarID, readonly [number, number]>;
  constellationIndex: ConstellationIndex;
  illustrationByAbbr: Map<string, ExistingIllustrationEntry>;
  canonicalCmiIllustration: string;
  canonicalIllusByAbbr: Map<string, string>;
}

let cached: CachedCatalog | null = null;

function getCatalog(): CachedCatalog {
  if (cached) return cached;

  const starCoords = new Map<StarID, readonly [number, number]>();
  for (const tuple of starIndexRaw as Array<[StarID, number, number]>) {
    starCoords.set(tuple[0], [tuple[1], tuple[2]]);
  }

  const defs = constellationsRaw as ExistingConstellationDef[];
  const constellationIndex = new ConstellationIndex(defs);

  const illustrationByAbbr = new Map<string, ExistingIllustrationEntry>();
  const canonicalIllusByAbbr = new Map<string, string>();
  for (const entry of existingIllustrationsRaw as ExistingIllustrationEntry[]) {
    if (entry.type === "existing") {
      illustrationByAbbr.set(entry.key, entry);
      canonicalIllusByAbbr.set(entry.key, canonicalizeJson(entry.illustration));
    }
  }

  cached = {
    starCoords,
    constellationIndex,
    illustrationByAbbr,
    canonicalCmiIllustration: canonicalizeJson(CANIS_MINOR_ILLUSTRATION),
    canonicalIllusByAbbr,
  };
  return cached;
}

function anchorsGeometryClose(a: AnchorData, b: AnchorData, tol = 1e-5): boolean {
  if (a.projection !== b.projection) return false;
  for (let i = 0; i < 3; i++) {
    if (Math.abs(a.center[i]! - b.center[i]!) > tol) return false;
    if (Math.abs(a.basis_u[i]! - b.basis_u[i]!) > tol) return false;
    if (Math.abs(a.basis_v[i]! - b.basis_v[i]!) > tol) return false;
  }
  if (Math.abs(a.bounds.cx - b.bounds.cx) > tol) return false;
  if (Math.abs(a.bounds.cy - b.bounds.cy) > tol) return false;
  if (Math.abs(a.bounds.size - b.bounds.size) > tol) return false;
  return true;
}

export interface ShareConsistencyTarget {
  name: string;
  motif: string;
  type: ConstellationType;
  stars: StarID[];
  edges: Edge[];
  illustration: VectorIllustration;
  anchor: AnchorData;
}

export function verifySharedConstellationConsistency(
  target: ShareConsistencyTarget
): { ok: true } | { ok: false; error: string } {
  const cat = getCatalog();

  for (const sid of target.stars) {
    if (!cat.starCoords.has(sid)) {
      return { ok: false, error: `未知の恒星IDが含まれています: ${sid}` };
    }
  }

  const match = cat.constellationIndex.match(target.edges);
  if (match.kind === "empty") {
    return { ok: false, error: "エッジ数が0の星座は公開できません" };
  }

  if (match.kind === "canis_minor") {
    if (
      target.type !== "canis_minor" ||
      target.name !== CANIS_MINOR_NAME ||
      target.motif !== CANIS_MINOR_MOTIF
    ) {
      return { ok: false, error: "1本線の星座はこいぬ座と一致する必要があります" };
    }
    if (canonicalizeJson(target.illustration) !== cat.canonicalCmiIllustration) {
      return { ok: false, error: "こいぬ座の固定線画が一致しません" };
    }
    const edge = target.edges[0]!;
    const vecMap = new Map<StarID, Vec3>();
    for (const sid of edge) {
      const coords = cat.starCoords.get(sid)!;
      vecMap.set(sid, raDecToVec3(coords[0], coords[1]));
    }
    const expectedAnchor = computeCanisArcAnchor(edge, vecMap);
    if (!anchorsGeometryClose(target.anchor, expectedAnchor)) {
      return { ok: false, error: "こいぬ座のアンカー配置が一致しません" };
    }
    return { ok: true };
  }

  if (match.kind === "existing") {
    const entry = cat.illustrationByAbbr.get(match.def.abbr);
    const expectedIllusJson = cat.canonicalIllusByAbbr.get(match.def.abbr);
    if (!entry || !entry.anchor || !expectedIllusJson) {
      return { ok: false, error: `既存星座アセットが不足しています: ${match.def.abbr}` };
    }
    if (
      target.type !== "existing" ||
      target.name !== match.def.name ||
      target.motif !== match.def.motif
    ) {
      return { ok: false, error: "既存星座の名称またはモチーフが一致しません" };
    }
    if (canonicalizeJson(target.illustration) !== expectedIllusJson) {
      return { ok: false, error: "既存星座の固定線画が一致しません" };
    }
    if (!anchorsGeometryClose(target.anchor, entry.anchor)) {
      return { ok: false, error: "既存星座のアンカー配置が一致しません" };
    }
    return { ok: true };
  }

  if (target.type !== "generated") {
    return { ok: false, error: "未知形状の星座種別は generated である必要があります" };
  }
  return { ok: true };
}
