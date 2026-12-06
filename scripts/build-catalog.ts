import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { normalizeGraph } from "../src/shared/graph";
import {
  computeAnchor,
  projectEdgesToLogicalSegments,
  raDecToVec3,
} from "../src/shared/projection";
import {
  CANIS_MINOR_ILLUSTRATION,
  CANIS_MINOR_MOTIF,
  CANIS_MINOR_NAME,
  CATALOG_VERSION,
  MAX_EDGES,
  type CatalogManifest,
  type Edge,
  type ExistingConstellationDef,
  type ExistingIllustrationEntry,
  type StarID,
  type StarRecord,
  type Vec3,
} from "../src/shared/types";
import { validateAnchorData, validateIllustration } from "../src/shared/vector-validator";
import { buildExistingIllustration } from "./handcrafted-illustrations";
import { IAU_88_JA } from "./iau88-ja";

const HYG_COMMIT = "3bf37f4b2d5460e1278286320d1d62fab9b493c1";
const HYG_URL = `https://raw.githubusercontent.com/astronexus/HYG-Database/${HYG_COMMIT}/hyg/CURRENT/hygdata_v41.csv`;

const STELLARIUM_COMMIT = "daace2add6a1bf886e8ee1934f51e9c69f818d18";
const STELLARIUM_URL = `https://raw.githubusercontent.com/Stellarium/stellarium/${STELLARIUM_COMMIT}/skycultures/modern/index.json`;

const ROOT_DIR = process.cwd();
const CACHE_DIR = join(ROOT_DIR, ".cache");
const OUT_DIR = join(ROOT_DIR, "public", "data");

async function fetchOrReadCache(filename: string, url: string): Promise<string> {
  mkdirSync(CACHE_DIR, { recursive: true });
  const cachePath = join(CACHE_DIR, filename);
  if (existsSync(cachePath)) {
    return readFileSync(cachePath, "utf-8");
  }
  console.log(`Downloading ${url} ...`);
  const res = await fetch(url, {
    headers: { "User-Agent": "hoshimusubi-catalog-builder" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url}: ${res.status} ${res.statusText}`);
  }
  const text = await res.text();
  writeFileSync(cachePath, text, "utf-8");
  return text;
}

function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      fields.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  fields.push(cur);
  return fields;
}

interface StellariumIndex {
  constellations: Array<{
    id: string;
    lines: number[][];
    common_name?: { english?: string; native?: string };
  }>;
}

interface HygRow {
  hygId: number;
  hip: number | null;
  proper: string | null;
  raDeg: number;
  decDeg: number;
  mag: number;
  ci: number;
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf-8").digest("hex");
}

async function main() {
  const [hygCsv, stelJsonRaw] = await Promise.all([
    fetchOrReadCache(`hygdata_v41_${HYG_COMMIT.slice(0, 8)}.csv`, HYG_URL),
    fetchOrReadCache(`stellarium_modern_${STELLARIUM_COMMIT.slice(0, 8)}.json`, STELLARIUM_URL),
  ]);

  const stelData = JSON.parse(stelJsonRaw) as StellariumIndex;
  const requiredHips = new Set<number>();

  interface ParsedStelConstellation {
    abbr: string;
    edges: Edge[];
    rawPolylines: number;
  }

  const parsedConstellations: ParsedStelConstellation[] = [];
  const seenAbbrs = new Set<string>();

  for (const c of stelData.constellations) {
    const match = /^CON modern ([A-Za-z]{3})$/.exec(c.id);
    if (!match) {
      throw new Error(`Unexpected Stellarium constellation id: ${c.id}`);
    }
    const abbr = match[1]!;
    if (!IAU_88_JA[abbr]) {
      throw new Error(`Missing Japanese metadata for IAU abbreviation: ${abbr}`);
    }
    seenAbbrs.add(abbr);

    const rawEdges: Edge[] = [];
    for (const polyline of c.lines) {
      for (let i = 0; i < polyline.length; i++) {
        const hip = polyline[i]!;
        if (!Number.isInteger(hip) || hip <= 0) {
          throw new Error(`Invalid HIP in ${c.id}: ${hip}`);
        }
        requiredHips.add(hip);
        if (i + 1 < polyline.length) {
          const nextHip = polyline[i + 1]!;
          if (hip !== nextHip) {
            const u: StarID = `hip:${hip}`;
            const v: StarID = `hip:${nextHip}`;
            rawEdges.push(u < v ? [u, v] : [v, u]);
          }
        }
      }
    }

    const { edges } = normalizeGraph(rawEdges);
    if (edges.length > MAX_EDGES) {
      throw new Error(`Constellation ${abbr} exceeds MAX_EDGES (${edges.length} > ${MAX_EDGES})`);
    }
    parsedConstellations.push({
      abbr,
      edges,
      rawPolylines: c.lines.length,
    });
  }

  if (seenAbbrs.size !== 88) {
    throw new Error(`Expected 88 IAU constellations, got ${seenAbbrs.size}`);
  }

  // Parse HYG v4.1 CSV
  const lines = hygCsv.split(/\r?\n/);
  if (lines.length < 2) {
    throw new Error("HYG CSV is empty");
  }
  const header = parseCsvLine(lines[0]!);
  const idxId = header.indexOf("id");
  const idxHip = header.indexOf("hip");
  const idxProper = header.indexOf("proper");
  const idxRa = header.indexOf("ra");
  const idxDec = header.indexOf("dec");
  const idxMag = header.indexOf("mag");
  const idxCi = header.indexOf("ci");

  if ([idxId, idxHip, idxProper, idxRa, idxDec, idxMag, idxCi].some((i) => i < 0)) {
    throw new Error(`Missing expected columns in HYG CSV header: ${header.join(",")}`);
  }

  let excludedSolar = 0;
  let excludedInvalidCoordsOrMag = 0;
  let missingCiCount = 0;
  const hipDuplicates: Array<{ hip: number; keptHygId: number; discardedHygId: number }> = [];

  const bestByHip = new Map<number, HygRow>();
  const nonHipStars: HygRow[] = [];

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.trim() === "") continue;
    const cols = parseCsvLine(line);
    const hygId = Number(cols[idxId]);
    const properRaw = (cols[idxProper] ?? "").trim();
    if (hygId === 0 || properRaw === "Sol") {
      excludedSolar++;
      continue;
    }

    const raStr = (cols[idxRa] ?? "").trim();
    const decStr = (cols[idxDec] ?? "").trim();
    const magStr = (cols[idxMag] ?? "").trim();
    if (raStr === "" || decStr === "" || magStr === "") {
      excludedInvalidCoordsOrMag++;
      continue;
    }

    const raHours = Number(raStr);
    const decDeg = Number(decStr);
    const mag = Number(magStr);
    if (!Number.isFinite(hygId) || !Number.isFinite(raHours) || !Number.isFinite(decDeg) || !Number.isFinite(mag)) {
      excludedInvalidCoordsOrMag++;
      continue;
    }

    let raDeg = raHours * 15;
    raDeg = ((raDeg % 360) + 360) % 360;
    if (raDeg >= 360) raDeg = 0;

    const ciStr = (cols[idxCi] ?? "").trim();
    let ci = 0.65;
    if (ciStr !== "" && Number.isFinite(Number(ciStr))) {
      ci = Number(ciStr);
    } else {
      missingCiCount++;
    }

    const hipStr = (cols[idxHip] ?? "").trim();
    const hipVal = hipStr !== "" && Number.isInteger(Number(hipStr)) && Number(hipStr) > 0 ? Number(hipStr) : null;

    const row: HygRow = {
      hygId,
      hip: hipVal,
      proper: properRaw !== "" ? properRaw : null,
      raDeg,
      decDeg,
      mag,
      ci,
    };

    if (hipVal !== null) {
      const existing = bestByHip.get(hipVal);
      if (!existing) {
        bestByHip.set(hipVal, row);
      } else if (row.hygId < existing.hygId) {
        hipDuplicates.push({ hip: hipVal, keptHygId: row.hygId, discardedHygId: existing.hygId });
        bestByHip.set(hipVal, row);
      } else {
        hipDuplicates.push({ hip: hipVal, keptHygId: existing.hygId, discardedHygId: row.hygId });
      }
    } else {
      nonHipStars.push(row);
    }
  }

  // Verify all required HIP IDs exist
  const unresolvedHips: number[] = [];
  for (const hip of requiredHips) {
    if (!bestByHip.has(hip)) {
      unresolvedHips.push(hip);
    }
  }
  if (unresolvedHips.length > 0) {
    throw new Error(`Unresolved Stellarium HIP IDs in HYG v4.1: ${unresolvedHips.join(", ")}`);
  }

  // Union of (mag <= 6.5) and (stars referenced by Stellarium modern lines)
  const stars: StarRecord[] = [];
  const starVecMap = new Map<StarID, Vec3>();

  for (const row of bestByHip.values()) {
    if (row.mag <= 6.5 || (row.hip !== null && requiredHips.has(row.hip))) {
      const id: StarID = `hip:${row.hip!}`;
      stars.push({
        id,
        name: row.proper,
        ra: row.raDeg,
        dec: row.decDeg,
        magnitude: row.mag,
        color_index: row.ci,
      });
      starVecMap.set(id, raDecToVec3(row.raDeg, row.decDeg));
    }
  }

  for (const row of nonHipStars) {
    if (row.mag <= 6.5) {
      const id: StarID = `hyg41:${row.hygId}`;
      stars.push({
        id,
        name: row.proper,
        ra: row.raDeg,
        dec: row.decDeg,
        magnitude: row.mag,
        color_index: row.ci,
      });
      starVecMap.set(id, raDecToVec3(row.raDeg, row.decDeg));
    }
  }

  stars.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  // Build constellations.v1.json (edges >= 2) and existing-illustrations.v1.json
  const zeroEdgeAbbrs: string[] = [];
  const oneEdgeAbbrs: string[] = [];
  const matchableDefs: ExistingConstellationDef[] = [];
  const illustrationEntries: ExistingIllustrationEntry[] = [];

  const sortedParsed = [...parsedConstellations].sort((a, b) =>
    a.abbr < b.abbr ? -1 : a.abbr > b.abbr ? 1 : 0
  );

  for (const pc of sortedParsed) {
    if (pc.edges.length === 0) {
      zeroEdgeAbbrs.push(pc.abbr);
      continue;
    }
    if (pc.edges.length === 1) {
      oneEdgeAbbrs.push(pc.abbr);
      continue;
    }
    const meta = IAU_88_JA[pc.abbr]!;
    const { stars: starIds, edges } = normalizeGraph(pc.edges);
    matchableDefs.push({
      abbr: pc.abbr,
      name: meta.name,
      motif: meta.motif,
      stars: starIds,
      edges,
    });

    const anchor = computeAnchor(edges, starVecMap);
    const anchorCheck = validateAnchorData(anchor);
    if (!anchorCheck.ok) {
      throw new Error(`Invalid anchor for ${pc.abbr}: ${anchorCheck.error}`);
    }

    const projected = projectEdgesToLogicalSegments(edges, starVecMap, anchor);
    const illustration = buildExistingIllustration(pc.abbr, projected.stars, projected.segments);
    const illusCheck = validateIllustration(illustration);
    if (!illusCheck.ok) {
      throw new Error(`Invalid illustration for ${pc.abbr}: ${illusCheck.error}`);
    }

    illustrationEntries.push({
      key: pc.abbr,
      type: "existing",
      name: meta.name,
      motif: meta.motif,
      illustration: illusCheck.value!,
      anchor,
    });
  }

  // Add Canis Minor special fixed illustration entry
  const cmiCheck = validateIllustration(CANIS_MINOR_ILLUSTRATION);
  if (!cmiCheck.ok) {
    throw new Error(`Invalid CANIS_MINOR_ILLUSTRATION: ${cmiCheck.error}`);
  }
  illustrationEntries.push({
    key: "CMi_SPECIAL",
    type: "canis_minor",
    name: CANIS_MINOR_NAME,
    motif: CANIS_MINOR_MOTIF,
    illustration: cmiCheck.value!,
    anchor: null,
  });

  mkdirSync(OUT_DIR, { recursive: true });

  const starsJson = JSON.stringify(stars);
  const constellationsJson = JSON.stringify(matchableDefs);
  const illustrationsJson = JSON.stringify(illustrationEntries);

  const reportObj = {
    catalog_version: CATALOG_VERSION,
    hyg_commit: HYG_COMMIT,
    stellarium_commit: STELLARIUM_COMMIT,
    total_stars_exported: stars.length,
    excluded_solar: excludedSolar,
    excluded_invalid_coords_or_mag: excludedInvalidCoordsOrMag,
    missing_color_index_defaulted: missingCiCount,
    hip_duplicates: hipDuplicates,
    unresolved_hips: unresolvedHips,
    iau_88_total: seenAbbrs.size,
    zero_edge_constellations: zeroEdgeAbbrs,
    one_edge_constellations_overridden_by_canis_minor: oneEdgeAbbrs,
    matchable_constellations_count: matchableDefs.length,
    matchable_constellations: matchableDefs.map((d) => ({
      abbr: d.abbr,
      name: d.name,
      edge_count: d.edges.length,
      star_count: d.stars.length,
    })),
  };
  const reportJson = JSON.stringify(reportObj, null, 2);

  writeFileSync(join(OUT_DIR, "stars.v1.json"), starsJson, "utf-8");
  writeFileSync(join(OUT_DIR, "constellations.v1.json"), constellationsJson, "utf-8");
  writeFileSync(join(OUT_DIR, "existing-illustrations.v1.json"), illustrationsJson, "utf-8");
  writeFileSync(join(OUT_DIR, "constellations-report.json"), reportJson, "utf-8");

  // Compact static star coordinate index for Workers (spec 15.2, 16.1)
  const workerDir = join(ROOT_DIR, "worker");
  mkdirSync(workerDir, { recursive: true });
  const workerStarIndex = stars.map((s) => [s.id, s.ra, s.dec] as const);
  writeFileSync(
    join(workerDir, "catalog-star-index.json"),
    JSON.stringify(workerStarIndex),
    "utf-8"
  );

  const manifest: CatalogManifest = {
    catalog_version: CATALOG_VERSION,
    generated_at: new Date().toISOString(),
    sources: {
      hyg: {
        version: "v4.1",
        commit: HYG_COMMIT,
        license: "CC BY-SA 4.0",
        url: "https://github.com/astronexus/HYG-Database/blob/main/hyg/README.md",
      },
      stellarium: {
        skyculture: "modern",
        commit: STELLARIUM_COMMIT,
        license: "CC BY-SA 4.0",
        url: "https://github.com/Stellarium/stellarium/tree/master/skycultures/modern",
      },
    },
    files: {
      "stars.v1.json": {
        sha256: sha256Hex(starsJson),
        bytes: Buffer.byteLength(starsJson, "utf-8"),
      },
      "constellations.v1.json": {
        sha256: sha256Hex(constellationsJson),
        bytes: Buffer.byteLength(constellationsJson, "utf-8"),
      },
      "existing-illustrations.v1.json": {
        sha256: sha256Hex(illustrationsJson),
        bytes: Buffer.byteLength(illustrationsJson, "utf-8"),
      },
      "constellations-report.json": {
        sha256: sha256Hex(reportJson),
        bytes: Buffer.byteLength(reportJson, "utf-8"),
      },
    },
  };

  writeFileSync(join(OUT_DIR, "manifest.v1.json"), JSON.stringify(manifest, null, 2), "utf-8");

  console.log(
    `Catalog build complete: ${stars.length} stars, ${matchableDefs.length} matchable constellations ` +
      `(0-edge: ${zeroEdgeAbbrs.length}, 1-edge->CMi: ${oneEdgeAbbrs.length}).`
  );
  console.log(
    `Excluded solar=${excludedSolar}, invalid=${excludedInvalidCoordsOrMag}, ` +
      `defaulted_ci=${missingCiCount}, hip_dups=${hipDuplicates.length}`
  );
}

main().catch((err) => {
  console.error("Catalog build failed:", err);
  process.exit(1);
});
