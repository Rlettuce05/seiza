import { normalizeGraph } from "./graph";
import { projectDirectionToLogical } from "./projection";
import {
  MAX_EDGES,
  type AnchorData,
  type Edge,
  type GenerationOutput,
  type JobStatus,
  type StarID,
  type Vec3,
} from "./types";
import { isValidMotif, isValidName } from "./vector-validator";

export const MAX_SAMPLED_EDGES = 96;
export const MAX_SAMPLED_STARS = 192;
export const MAX_STRUCTURED_GRAPH_BYTES = 24 * 1024;

export interface StructuredStarNode {
  id: string;
  x: number;
  y: number;
}

export interface StructuredGraphInput {
  total_stars: number;
  total_edges: number;
  stars: StructuredStarNode[];
  edges: [string, string][];
}

export interface RetryContext {
  name: string;
  motif: string;
}

export interface GenerationCreateResponse {
  job_id: string;
  status: JobStatus;
  expires_at: number;
}

export interface GenerationJobResponse {
  job_id: string;
  status: JobStatus;
  error_code: string | null;
  result: GenerationOutput | null;
  partial: RetryContext | null;
  expires_at: number;
}

function round3(v: number): number {
  const r = Math.round(v * 1000) / 1000;
  return r < 0 ? 0 : r > 1 ? 1 : r;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return false;
  }
  return true;
}

/**
 * Build bounded structured JSON input for AI (spec 6.3).
 */
export function buildStructuredGraphInput(
  rawEdges: readonly Edge[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  anchor: AnchorData
): StructuredGraphInput {
  const { stars: allStars, edges: sortedEdges } = normalizeGraph(rawEdges);
  const totalEdges = sortedEdges.length;
  const k = Math.min(MAX_SAMPLED_EDGES, totalEdges);

  const sampledEdges: Edge[] = [];
  const usedStarSet = new Set<StarID>();
  for (let i = 0; i < k; i++) {
    const idx = Math.floor((i * totalEdges) / k);
    const edge = sortedEdges[idx]!;
    sampledEdges.push(edge);
    usedStarSet.add(edge[0]);
    usedStarSet.add(edge[1]);
  }

  const usedStarsSorted = Array.from(usedStarSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const aliasMap = new Map<StarID, string>();
  const stars: StructuredStarNode[] = [];

  for (let i = 0; i < usedStarsSorted.length; i++) {
    const sid = usedStarsSorted[i]!;
    const alias = `s${String(i + 1).padStart(3, "0")}`;
    aliasMap.set(sid, alias);
    const vec = starVecMap.get(sid);
    if (!vec) throw new Error(`Missing vector for star ${sid}`);
    const pt = projectDirectionToLogical(vec, anchor);
    stars.push({
      id: alias,
      x: round3(pt.X / 512),
      y: round3(pt.Y / 512),
    });
  }

  const edges: [string, string][] = sampledEdges.map(([u, v]) => {
    const au = aliasMap.get(u)!;
    const av = aliasMap.get(v)!;
    return au < av ? [au, av] : [av, au];
  });

  return {
    total_stars: allStars.length,
    total_edges: totalEdges,
    stars,
    edges,
  };
}

export function validateStructuredGraphInput(
  input: unknown
): { ok: true; value: StructuredGraphInput } | { ok: false; error: string } {
  if (!isPlainObject(input)) {
    return { ok: false, error: "graph must be an object" };
  }
  if (!hasOnlyKeys(input, ["total_stars", "total_edges", "stars", "edges"])) {
    return { ok: false, error: "graph contains unknown keys" };
  }
  const jsonBytes = new TextEncoder().encode(JSON.stringify(input)).byteLength;
  if (jsonBytes > MAX_STRUCTURED_GRAPH_BYTES) {
    return { ok: false, error: "graph exceeds 24 KiB" };
  }

  const { total_stars, total_edges, stars, edges } = input;
  if (
    typeof total_stars !== "number" ||
    !Number.isInteger(total_stars) ||
    total_stars < 2 ||
    total_stars > MAX_EDGES * 2
  ) {
    return { ok: false, error: "Invalid total_stars" };
  }
  if (
    typeof total_edges !== "number" ||
    !Number.isInteger(total_edges) ||
    total_edges < 2 ||
    total_edges > MAX_EDGES
  ) {
    return { ok: false, error: "Invalid total_edges" };
  }
  if (!Array.isArray(stars) || stars.length < 2 || stars.length > MAX_SAMPLED_STARS) {
    return { ok: false, error: "Invalid stars array count" };
  }
  if (!Array.isArray(edges) || edges.length < 1 || edges.length > MAX_SAMPLED_EDGES) {
    return { ok: false, error: "Invalid edges array count" };
  }

  const starIds = new Set<string>();
  const validStars: StructuredStarNode[] = [];
  for (let i = 0; i < stars.length; i++) {
    const s = stars[i];
    if (!isPlainObject(s) || !hasOnlyKeys(s, ["id", "x", "y"])) {
      return { ok: false, error: `Invalid star object at ${i}` };
    }
    if (typeof s.id !== "string" || s.id.length === 0 || s.id.length > 16 || starIds.has(s.id)) {
      return { ok: false, error: `Invalid or duplicate star id at ${i}` };
    }
    if (
      typeof s.x !== "number" ||
      typeof s.y !== "number" ||
      !Number.isFinite(s.x) ||
      !Number.isFinite(s.y) ||
      s.x < 0 ||
      s.x > 1 ||
      s.y < 0 ||
      s.y > 1
    ) {
      return { ok: false, error: `Invalid star coords at ${i}` };
    }
    starIds.add(s.id);
    validStars.push({ id: s.id, x: s.x, y: s.y });
  }

  const edgeKeys = new Set<string>();
  const validEdges: [string, string][] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i];
    if (!Array.isArray(e) || e.length !== 2 || typeof e[0] !== "string" || typeof e[1] !== "string") {
      return { ok: false, error: `Invalid edge tuple at ${i}` };
    }
    const [u, v] = e;
    if (u === v || !starIds.has(u) || !starIds.has(v)) {
      return { ok: false, error: `Invalid edge endpoints at ${i}` };
    }
    const key = u < v ? `${u}|${v}` : `${v}|${u}`;
    if (edgeKeys.has(key)) {
      return { ok: false, error: `Duplicate edge at ${i}` };
    }
    edgeKeys.add(key);
    validEdges.push([u, v]);
  }

  return {
    ok: true,
    value: {
      total_stars,
      total_edges,
      stars: validStars,
      edges: validEdges,
    },
  };
}

export function validateRetryContext(
  input: unknown
): { ok: true; value: RetryContext } | { ok: false; error: string } {
  if (!isPlainObject(input) || !hasOnlyKeys(input, ["name", "motif"])) {
    return { ok: false, error: "Invalid retry_context object" };
  }
  if (!isValidName(input.name) || !isValidMotif(input.motif)) {
    return { ok: false, error: "Invalid retry_context name or motif" };
  }
  return {
    ok: true,
    value: { name: input.name, motif: input.motif },
  };
}
