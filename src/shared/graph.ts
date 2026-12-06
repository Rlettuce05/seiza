import type { Edge, Graph, StarID } from "./types";

const STAR_ID_RE = /^(hip|hyg41):[1-9]\d*$|^hyg41:0$/;

export function isValidStarId(id: unknown): id is StarID {
  return typeof id === "string" && STAR_ID_RE.test(id);
}

/**
 * Normalize an undirected edge so u < v lexicographically.
 * Throws if self-loop (u === v).
 */
export function normalizeEdge(u: StarID, v: StarID): Edge {
  if (u === v) {
    throw new Error(`Self-loop edge is not allowed: ${u}`);
  }
  return u < v ? [u, v] : [v, u];
}

export function edgeKey(u: StarID, v: StarID): string {
  return u < v ? `${u}|${v}` : `${v}|${u}`;
}

export function compareEdges(a: Edge, b: Edge): number {
  if (a[0] !== b[0]) {
    return a[0] < b[0] ? -1 : 1;
  }
  if (a[1] !== b[1]) {
    return a[1] < b[1] ? -1 : 1;
  }
  return 0;
}

/**
 * Deduplicate and sort edges lexicographically, and compute sorted star IDs from endpoints.
 */
export function normalizeGraph(rawEdges: readonly Edge[]): Graph {
  const seen = new Set<string>();
  const edges: Edge[] = [];
  const starSet = new Set<StarID>();

  for (const [rawU, rawV] of rawEdges) {
    if (rawU === rawV) continue;
    const norm = normalizeEdge(rawU, rawV);
    const key = `${norm[0]}|${norm[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(norm);
    starSet.add(norm[0]);
    starSet.add(norm[1]);
  }

  edges.sort(compareEdges);
  const stars = Array.from(starSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return { stars, edges };
}

export function edgesSignature(rawEdges: readonly Edge[]): string[] {
  const keys = new Set<string>();
  for (const [u, v] of rawEdges) {
    if (u === v) continue;
    keys.add(edgeKey(u, v));
  }
  return Array.from(keys).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function areEdgeSetsEqual(a: readonly Edge[], b: readonly Edge[]): boolean {
  const sigA = edgesSignature(a);
  const sigB = edgesSignature(b);
  if (sigA.length !== sigB.length) return false;
  for (let i = 0; i < sigA.length; i++) {
    if (sigA[i] !== sigB[i]) return false;
  }
  return true;
}

/**
 * Generate a 26-char Crockford Base32 ULID locally.
 */
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export function generateUlid(nowMs = Date.now()): string {
  const chars = new Array<string>(26);
  let t = Math.floor(nowMs);
  for (let i = 9; i >= 0; i--) {
    chars[i] = CROCKFORD[t % 32]!;
    t = Math.floor(t / 32);
  }
  const rand = new Uint8Array(10);
  globalThis.crypto.getRandomValues(rand);
  // Encode 80 random bits into 16 Crockford chars (5 bits each)
  let bitBuffer = 0;
  let bitCount = 0;
  let outIdx = 10;
  for (let i = 0; i < rand.length; i++) {
    bitBuffer = (bitBuffer << 8) | rand[i]!;
    bitCount += 8;
    while (bitCount >= 5 && outIdx < 26) {
      bitCount -= 5;
      chars[outIdx++] = CROCKFORD[(bitBuffer >> bitCount) & 0x1f]!;
    }
  }
  return chars.join("");
}
