import {
  MAX_BEZIER_DEPTH,
  MAX_FLATTENED_VERTICES,
  type AnchorData,
  type Edge,
  type StarID,
  type Vec3,
  type VectorIllustration,
} from "./types";

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ONE_DEG_RAD = 1 * DEG_TO_RAD;
const MIN_DISPLAY_ANGLE_RAD = 0.25 * DEG_TO_RAD;
const AEQD_MAX_ANGULAR_RADIUS_RAD = 150 * DEG_TO_RAD;
const AEQD_CORNER_LIMIT_RAD = Math.PI - 1 * DEG_TO_RAD;
const AEQD_CLIP_RADIUS = Math.PI - 1e-6;
const CANIS_LAT_SCALE_MAX = Math.PI / 768;

// Vector helpers
export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function norm3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function normalize3(a: Vec3): Vec3 {
  const n = norm3(a);
  if (n === 0) return [1, 0, 0];
  return [a[0] / n, a[1] / n, a[2] / n];
}

export function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

export function normalizeAngleRad(rad: number): number {
  let r = (rad + Math.PI) % (2 * Math.PI);
  if (r < 0) r += 2 * Math.PI;
  r -= Math.PI;
  if (r >= Math.PI) r -= 2 * Math.PI;
  return r;
}

/**
 * Right-handed celestial sphere unit vector (spec 3.2):
 * x = cos(dec) * cos(ra), y = cos(dec) * sin(ra), z = sin(dec)
 */
export function raDecToVec3(raDeg: number, decDeg: number): Vec3 {
  const alpha = raDeg * DEG_TO_RAD;
  const delta = decDeg * DEG_TO_RAD;
  const cosD = Math.cos(delta);
  return [cosD * Math.cos(alpha), cosD * Math.sin(alpha), Math.sin(delta)];
}

export function vec3ToRaDec(v: Vec3): { ra: number; dec: number } {
  const u = normalize3(v);
  const dec = Math.asin(clamp(u[2], -1, 1)) * RAD_TO_DEG;
  let ra = Math.atan2(u[1], u[0]) * RAD_TO_DEG;
  if (ra < 0) ra += 360;
  if (ra >= 360) ra -= 360;
  return { ra, dec };
}

/**
 * Minimum-absolute-dot standard basis vector (ties broken x -> y -> z)
 * projected onto tangent plane of unit vector `n` and normalized.
 */
function orthogonalTangentFallback(n: Vec3): Vec3 {
  const bases: Vec3[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  let best = bases[0]!;
  let bestAbs = Math.abs(dot3(best, n));
  for (let i = 1; i < bases.length; i++) {
    const candidate = bases[i]!;
    const absDot = Math.abs(dot3(candidate, n));
    if (absDot < bestAbs) {
      bestAbs = absDot;
      best = candidate;
    }
  }
  const proj = sub3(best, scale3(n, dot3(best, n)));
  return normalize3(proj);
}

/**
 * Build tangent basis (u, v) at unit center `c` (spec 7.2 step 4).
 * Celestial north pole n=(0,0,1) projected to tangent plane gives v, u = v x c, so u x v = c.
 */
export function buildTangentBasis(c: Vec3): { basis_u: Vec3; basis_v: Vec3 } {
  const north: Vec3 = [0, 0, 1];
  const vRaw = sub3(north, scale3(c, dot3(north, c)));
  const v = norm3(vRaw) >= 1e-8 ? normalize3(vRaw) : orthogonalTangentFallback(c);
  const u = normalize3(cross3(v, c));
  return { basis_u: u, basis_v: v };
}

export interface ArcParam {
  kind: "normal" | "antipodal" | "same";
  a: Vec3;
  b: Vec3;
  d: Vec3; // unit tangent at a toward b
  omega: number;
}

export function buildArcParam(aRaw: Vec3, bRaw: Vec3): ArcParam {
  const a = normalize3(aRaw);
  const b = normalize3(bRaw);
  const sumNorm = norm3(add3(a, b));
  const c = cross3(a, b);
  const sinOmega = norm3(c);
  const cosOmega = dot3(a, b);
  const omega = Math.atan2(sinOmega, cosOmega);

  if (omega < 1e-10) {
    return { kind: "same", a, b, d: orthogonalTangentFallback(a), omega: 0 };
  }
  if (sumNorm < 1e-10) {
    const t = orthogonalTangentFallback(a);
    return { kind: "antipodal", a, b, d: t, omega: Math.PI };
  }
  // d = normalize((a x b) x a)
  const d = normalize3(cross3(c, a));
  return { kind: "normal", a, b, d, omega };
}

export function evalArc(arc: ArcParam, t: number): Vec3 {
  if (arc.kind === "same") return arc.a;
  return normalize3(add3(scale3(arc.a, Math.cos(t)), scale3(arc.d, Math.sin(t))));
}

/**
 * Sample great-circle arc according to spec 4.2.
 */
export function sampleGreatCircleArc(a: Vec3, b: Vec3): Vec3[] {
  const arc = buildArcParam(a, b);
  if (arc.kind === "same") {
    return [arc.a];
  }
  if (arc.kind === "antipodal") {
    const pts: Vec3[] = [];
    for (let k = 0; k <= 180; k++) {
      const t = (k / 180) * Math.PI;
      pts.push(evalArc(arc, t));
    }
    return pts;
  }
  const steps = Math.max(1, Math.ceil(arc.omega / ONE_DEG_RAD));
  const pts: Vec3[] = [];
  for (let k = 0; k <= steps; k++) {
    const t = (k / steps) * arc.omega;
    pts.push(evalArc(arc, t));
  }
  return pts;
}

/**
 * Analytical maximum angular distance from candidate point `q` to great-circle arc (spec 7.2 step 2).
 * p(t) = a cos t + d sin t, 0 <= t <= omega
 * q . p(t) = A cos t + B sin t. Max angle corresponds to minimum dot product.
 */
export function maxAngularDistanceToArc(q: Vec3, arc: ArcParam): number {
  if (arc.kind === "same") {
    return Math.acos(clamp(dot3(q, arc.a), -1, 1));
  }
  const A = dot3(q, arc.a);
  const B = dot3(q, arc.d);
  let minDot = Math.min(A, A * Math.cos(arc.omega) + B * Math.sin(arc.omega));

  // Stationary points: -A sin t + B cos t = 0 => t = atan2(B, A) + k*pi
  const baseT = Math.atan2(B, A);
  for (let k = -2; k <= 3; k++) {
    const t = baseT + k * Math.PI;
    if (t > 0 && t < arc.omega) {
      const val = A * Math.cos(t) + B * Math.sin(t);
      if (val < minDot) minDot = val;
    }
  }
  return Math.acos(clamp(minDot, -1, 1));
}

// Precompute 256-point Fibonacci sphere grid (spec 7.2 step 2)
const FIBONACCI_GRID_256: Vec3[] = (() => {
  const phiRatio = (1 + Math.sqrt(5)) / 2;
  const invPhiSq = 1 / (phiRatio * phiRatio);
  const pts: Vec3[] = [];
  for (let i = 0; i < 256; i++) {
    const z = 1 - (2 * i + 1) / 256;
    const r = Math.sqrt(Math.max(0, 1 - z * z));
    const phi = 2 * Math.PI * i * invPhiSq;
    pts.push([r * Math.cos(phi), r * Math.sin(phi), z]);
  }
  return pts;
})();

// --- Projections ---

export function projectAeqdPoint(p: Vec3, c: Vec3, u: Vec3, v: Vec3): { x: number; y: number } {
  const sinTheta = norm3(cross3(c, p));
  const cosTheta = dot3(c, p);
  const theta = Math.atan2(sinTheta, cosTheta);
  if (theta < 1e-12) {
    return { x: 0, y: 0 };
  }
  const tangentRaw = sub3(p, scale3(c, cosTheta));
  const tangentNorm = norm3(tangentRaw);
  if (tangentNorm < 1e-15) {
    // Antipodal point (theta ~ pi): pick deterministic fallback direction
    const fallback = orthogonalTangentFallback(c);
    return { x: theta * dot3(fallback, u), y: theta * dot3(fallback, v) };
  }
  const t = scale3(tangentRaw, 1 / tangentNorm);
  return { x: theta * dot3(t, u), y: theta * dot3(t, v) };
}

export function unprojectAeqdPoint(x: number, y: number, c: Vec3, u: Vec3, v: Vec3): Vec3 {
  const r = Math.hypot(x, y);
  if (r < 1e-12) {
    return c;
  }
  const cosR = Math.cos(r);
  const sinROverR = Math.sin(r) / r;
  const tangent = add3(scale3(u, x * sinROverR), scale3(v, y * sinROverR));
  return normalize3(add3(scale3(c, cosR), tangent));
}

export function projectEquirectangularLonLat(
  p: Vec3,
  c: Vec3,
  u: Vec3,
  v: Vec3
): { lon: number; lat: number } {
  const lon = Math.atan2(dot3(p, u), dot3(p, c));
  const lat = Math.asin(clamp(dot3(p, v), -1, 1));
  return { lon, lat };
}

export function unprojectSphereLonLat(
  lon: number,
  lat: number,
  c: Vec3,
  u: Vec3,
  v: Vec3
): Vec3 {
  const cosLat = Math.cos(lat);
  return normalize3(
    add3(
      add3(scale3(c, cosLat * Math.cos(lon)), scale3(u, cosLat * Math.sin(lon))),
      scale3(v, Math.sin(lat))
    )
  );
}

/**
 * Forward projection from unit sphere direction to logical [0, 512]^2 coordinates.
 */
export function projectDirectionToLogical(p: Vec3, anchor: AnchorData): { X: number; Y: number } {
  const { projection, center, basis_u, basis_v, bounds } = anchor;
  if (projection === "aeqd") {
    const { x, y } = projectAeqdPoint(p, center, basis_u, basis_v);
    const X = ((x - bounds.cx) / bounds.size + 0.5) * 512;
    const Y = (0.5 - (y - bounds.cy) / bounds.size) * 512;
    return { X, Y };
  }
  if (projection === "equirectangular") {
    const { lon, lat } = projectEquirectangularLonLat(p, center, basis_u, basis_v);
    const X = 256 * (1 + lon / Math.PI);
    const Y = 256 * (1 - lat / Math.PI);
    return { X, Y };
  }
  // canis_arc
  const omegaDisp = bounds.size / 2;
  const latScale = Math.min(omegaDisp / 256, CANIS_LAT_SCALE_MAX);
  const { lon, lat } = projectEquirectangularLonLat(p, center, basis_u, basis_v);
  const X = 256 + (256 * lon) / omegaDisp;
  const Y = 256 - lat / latScale;
  return { X, Y };
}

/**
 * Inverse projection from logical [0, 512]^2 coordinates (without scale/rotation) to unit sphere direction.
 */
export function unprojectLogicalToDirection(X: number, Y: number, anchor: AnchorData): Vec3 {
  const { projection, center, basis_u, basis_v, bounds } = anchor;
  if (projection === "aeqd") {
    const x = bounds.cx + (X / 512 - 0.5) * bounds.size;
    const y = bounds.cy + (0.5 - Y / 512) * bounds.size;
    return unprojectAeqdPoint(x, y, center, basis_u, basis_v);
  }
  if (projection === "equirectangular") {
    const lon = Math.PI * (X / 256 - 1);
    const lat = Math.PI * (1 - Y / 256);
    return unprojectSphereLonLat(lon, lat, center, basis_u, basis_v);
  }
  // canis_arc
  const omegaDisp = bounds.size / 2;
  const latScale = Math.min(omegaDisp / 256, CANIS_LAT_SCALE_MAX);
  const lon = ((X - 256) * omegaDisp) / 256;
  const lat = (256 - Y) * latScale;
  return unprojectSphereLonLat(lon, lat, center, basis_u, basis_v);
}

/**
 * Compute AnchorData for any graph of >= 2 edges (or generic graph) using spec 7.2 - 7.3.
 */
export function computeAnchor(
  edges: readonly Edge[],
  starVecMap: ReadonlyMap<StarID, Vec3>
): AnchorData {
  // Collect sorted unique star IDs
  const starSet = new Set<StarID>();
  for (const [u, v] of edges) {
    starSet.add(u);
    starSet.add(v);
  }
  const sortedStars = Array.from(starSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sortedStars.length === 0) {
    throw new Error("Cannot compute anchor for empty graph");
  }

  // c0: average direction or lexicographically smallest star
  let sumVec: Vec3 = [0, 0, 0];
  for (const id of sortedStars) {
    const vec = starVecMap.get(id);
    if (!vec) throw new Error(`Missing star vector for ${id}`);
    sumVec = add3(sumVec, vec);
  }
  const avgVec = scale3(sumVec, 1 / sortedStars.length);
  const c0 = norm3(avgVec) >= 1e-8 ? normalize3(avgVec) : starVecMap.get(sortedStars[0]!)!;

  // Build arc params for all edges
  const arcs: ArcParam[] = edges.map(([u, v]) => {
    const a = starVecMap.get(u);
    const b = starVecMap.get(v);
    if (!a || !b) throw new Error(`Missing star vector for edge ${u}-${v}`);
    return buildArcParam(a, b);
  });

  // Evaluate 257 candidates: c0 + 256 Fibonacci grid points
  let bestCenter = c0;
  let bestMaxAngle = Infinity;

  const evalCandidate = (q: Vec3) => {
    let maxAngle = 0;
    for (let i = 0; i < arcs.length; i++) {
      const ang = maxAngularDistanceToArc(q, arcs[i]!);
      if (ang > maxAngle) maxAngle = ang;
    }
    if (maxAngle < bestMaxAngle) {
      bestMaxAngle = maxAngle;
      bestCenter = q;
    }
  };

  evalCandidate(c0);
  for (let i = 0; i < FIBONACCI_GRID_256.length; i++) {
    evalCandidate(FIBONACCI_GRID_256[i]!);
  }

  const { basis_u, basis_v } = buildTangentBasis(bestCenter);

  // Check AEQD conditions (spec 7.3 A)
  if (bestMaxAngle <= AEQD_MAX_ANGULAR_RADIUS_RAD) {
    let xMin = Infinity;
    let xMax = -Infinity;
    let yMin = Infinity;
    let yMax = -Infinity;

    for (const [uId, vId] of edges) {
      const pts = sampleGreatCircleArc(starVecMap.get(uId)!, starVecMap.get(vId)!);
      for (const p of pts) {
        const { x, y } = projectAeqdPoint(p, bestCenter, basis_u, basis_v);
        if (x < xMin) xMin = x;
        if (x > xMax) xMax = x;
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;
      }
    }

    const cx = (xMin + xMax) / 2;
    const cy = (yMin + yMax) / 2;
    const span = Math.max(xMax - xMin, yMax - yMin, MIN_DISPLAY_ANGLE_RAD);
    const size = span / 0.7;
    const cornerDist = Math.hypot(Math.abs(cx) + 0.5 * size, Math.abs(cy) + 0.5 * size);

    if (cornerDist < AEQD_CORNER_LIMIT_RAD) {
      return {
        projection: "aeqd",
        center: bestCenter,
        basis_u,
        basis_v,
        bounds: { cx, cy, size },
        scale: 1.0,
        rotation: 0.0,
      };
    }
  }

  // Equirectangular fallback (spec 7.3 B)
  return {
    projection: "equirectangular",
    center: bestCenter,
    basis_u,
    basis_v,
    bounds: { cx: 0, cy: 0, size: 2 * Math.PI },
    scale: 1.0,
    rotation: 0.0,
  };
}

/**
 * Compute dedicated AnchorData for the 1-edge Canis Minor special case (spec 7.5).
 */
export function computeCanisArcAnchor(edge: Edge, starVecMap: ReadonlyMap<StarID, Vec3>): AnchorData {
  const [idA, idB] = edge[0] < edge[1] ? [edge[0], edge[1]] : [edge[1], edge[0]];
  const vecA = starVecMap.get(idA);
  const vecB = starVecMap.get(idB);
  if (!vecA || !vecB) {
    throw new Error(`Missing star vector for Canis Minor edge ${idA}-${idB}`);
  }

  const arc = buildArcParam(vecA, vecB);
  let center: Vec3;
  let basis_u: Vec3;
  let basis_v: Vec3;

  if (arc.kind === "same") {
    center = arc.a;
    const tb = buildTangentBasis(center);
    basis_u = tb.basis_u;
    basis_v = tb.basis_v;
  } else if (arc.kind === "antipodal") {
    center = arc.d; // p(pi/2) = t
    basis_u = scale3(arc.a, -1); // p'(pi/2) = -a
    basis_v = normalize3(cross3(center, basis_u));
  } else {
    const midT = arc.omega / 2;
    center = evalArc(arc, midT);
    // p'(t) = -a sin t + d cos t
    basis_u = normalize3(add3(scale3(arc.a, -Math.sin(midT)), scale3(arc.d, Math.cos(midT))));
    basis_v = normalize3(cross3(center, basis_u));
  }

  const omegaDisp = Math.max(arc.omega, MIN_DISPLAY_ANGLE_RAD);
  return {
    projection: "canis_arc",
    center,
    basis_u,
    basis_v,
    bounds: { cx: 0, cy: 0, size: 2 * omegaDisp },
    scale: 1.0,
    rotation: 0.0,
  };
}

/**
 * Project edges of a graph onto 512x512 logical canvas segments for AI input image & Canvas 2D export.
 * Properly handles equirectangular +/-pi seam unwrapping and polar splits (spec 6.2, 7.3 B).
 */
export interface LogicalSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function projectEdgesToLogicalSegments(
  edges: readonly Edge[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  anchor: AnchorData
): { stars: Array<{ id: StarID; X: number; Y: number }>; segments: LogicalSegment2D[] } {
  const starSet = new Set<StarID>();
  for (const [u, v] of edges) {
    starSet.add(u);
    starSet.add(v);
  }

  const stars: Array<{ id: StarID; X: number; Y: number }> = [];
  for (const id of Array.from(starSet).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const v = starVecMap.get(id);
    if (!v) continue;
    const pt = projectDirectionToLogical(v, anchor);
    stars.push({ id, X: pt.X, Y: pt.Y });
  }

  const segments: LogicalSegment2D[] = [];
  for (const [u, v] of edges) {
    const a = starVecMap.get(u);
    const b = starVecMap.get(v);
    if (!a || !b) continue;
    const arcPts = sampleGreatCircleArc(a, b);
    if (arcPts.length < 2) continue;

    if (anchor.projection !== "equirectangular") {
      for (let i = 0; i < arcPts.length - 1; i++) {
        const p1 = projectDirectionToLogical(arcPts[i]!, anchor);
        const p2 = projectDirectionToLogical(arcPts[i + 1]!, anchor);
        segments.push({ x1: p1.X, y1: p1.Y, x2: p2.X, y2: p2.Y });
      }
      continue;
    }

    // Equirectangular: unwrap consecutive longitudes and split across +/-pi seam (X in [0, 512])
    const lonLats = arcPts.map((p) =>
      projectEquirectangularLonLat(p, anchor.center, anchor.basis_u, anchor.basis_v)
    );
    for (let i = 0; i < lonLats.length - 1; i++) {
      const p1 = lonLats[i]!;
      const p2 = lonLats[i + 1]!;
      const nearPole1 = Math.abs(Math.abs(p1.lat) - Math.PI / 2) < 1e-6;
      const nearPole2 = Math.abs(Math.abs(p2.lat) - Math.PI / 2) < 1e-6;
      if (nearPole1 || nearPole2) {
        // Pole: longitude undefined, drop degenerate cross-map chord
        continue;
      }

      let dLon = p2.lon - p1.lon;
      while (dLon > Math.PI) dLon -= 2 * Math.PI;
      while (dLon < -Math.PI) dLon += 2 * Math.PI;
      const unwrappedLon2 = p1.lon + dLon;

      const toX = (lon: number) => 256 * (1 + lon / Math.PI);
      const toY = (lat: number) => 256 * (1 - lat / Math.PI);

      if (unwrappedLon2 > Math.PI) {
        const t = (Math.PI - p1.lon) / (unwrappedLon2 - p1.lon);
        const latCross = p1.lat + t * (p2.lat - p1.lat);
        segments.push({ x1: toX(p1.lon), y1: toY(p1.lat), x2: 512, y2: toY(latCross) });
        segments.push({ x1: 0, y1: toY(latCross), x2: toX(unwrappedLon2 - 2 * Math.PI), y2: toY(p2.lat) });
      } else if (unwrappedLon2 < -Math.PI) {
        const t = (-Math.PI - p1.lon) / (unwrappedLon2 - p1.lon);
        const latCross = p1.lat + t * (p2.lat - p1.lat);
        segments.push({ x1: toX(p1.lon), y1: toY(p1.lat), x2: 0, y2: toY(latCross) });
        segments.push({ x1: 512, y1: toY(latCross), x2: toX(unwrappedLon2 + 2 * Math.PI), y2: toY(p2.lat) });
      } else {
        segments.push({ x1: toX(p1.lon), y1: toY(p1.lat), x2: toX(unwrappedLon2), y2: toY(p2.lat) });
      }
    }
  }

  return { stars, segments };
}

// --- Illustration Tessellation & Clipping (spec 7.4, 7.5) ---

function transformLogicalPoint(x: number, y: number, scale: number, rotation: number): [number, number] {
  const dx = (x - 256) * scale;
  const dy = (y - 256) * scale;
  const cosR = Math.cos(rotation);
  const sinR = Math.sin(rotation);
  return [256 + dx * cosR - dy * sinR, 256 + dx * sinR + dy * cosR];
}

/**
 * Clip a 2D segment against an axis-aligned rectangle [minX, maxX] x [minY, maxY] using Liang-Barsky.
 */
function clipSegmentRect(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;

  const checks: Array<[number, number]> = [
    [-dx, x0 - minX],
    [dx, maxX - x0],
    [-dy, y0 - minY],
    [dy, maxY - y0],
  ];

  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }

  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/**
 * Clip a 2D segment in projection-plane coords (x, y) against circle x^2 + y^2 <= R^2.
 */
function clipSegmentDisk(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  maxRadius: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const a = dx * dx + dy * dy;
  const rSq = maxRadius * maxRadius;

  if (a < 1e-20) {
    return x0 * x0 + y0 * y0 <= rSq ? [x0, y0, x1, y1] : null;
  }

  const b = 2 * (x0 * dx + y0 * dy);
  const c = x0 * x0 + y0 * y0 - rSq;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;

  const sqrtDisc = Math.sqrt(disc);
  const root1 = (-b - sqrtDisc) / (2 * a);
  const root2 = (-b + sqrtDisc) / (2 * a);
  const t0 = Math.max(0, root1);
  const t1 = Math.min(1, root2);
  if (t0 > t1) return null;

  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

function logicalToDomainPoint(X: number, Y: number, anchor: AnchorData): [number, number] {
  if (anchor.projection === "aeqd") {
    return [
      anchor.bounds.cx + (X / 512 - 0.5) * anchor.bounds.size,
      anchor.bounds.cy + (0.5 - Y / 512) * anchor.bounds.size,
    ];
  }
  if (anchor.projection === "equirectangular") {
    return [X, Y];
  }
  // canis_arc: return [lon, lat]
  const omegaDisp = anchor.bounds.size / 2;
  const latScale = Math.min(omegaDisp / 256, CANIS_LAT_SCALE_MAX);
  return [((X - 256) * omegaDisp) / 256, (256 - Y) * latScale];
}

function domainPointToSphere(dx: number, dy: number, anchor: AnchorData): Vec3 {
  if (anchor.projection === "aeqd") {
    return unprojectAeqdPoint(dx, dy, anchor.center, anchor.basis_u, anchor.basis_v);
  }
  if (anchor.projection === "equirectangular") {
    const lon = Math.PI * (dx / 256 - 1);
    const lat = Math.PI * (1 - dy / 256);
    return unprojectSphereLonLat(lon, lat, anchor.center, anchor.basis_u, anchor.basis_v);
  }
  return unprojectSphereLonLat(dx, dy, anchor.center, anchor.basis_u, anchor.basis_v);
}

function clipDomainSegment(
  d0: [number, number],
  d1: [number, number],
  anchor: AnchorData
): [number, number, number, number] | null {
  if (anchor.projection === "aeqd") {
    return clipSegmentDisk(d0[0], d0[1], d1[0], d1[1], AEQD_CLIP_RADIUS);
  }
  if (anchor.projection === "equirectangular") {
    // Central band Y in [128, 384] and X in [0, 512]
    return clipSegmentRect(d0[0], d0[1], d1[0], d1[1], 0, 512, 128, 384);
  }
  // canis_arc: lon in [-pi, pi], lat in [-pi/2, pi/2]
  return clipSegmentRect(
    d0[0],
    d0[1],
    d1[0],
    d1[1],
    -Math.PI,
    Math.PI,
    -Math.PI / 2,
    Math.PI / 2
  );
}

export interface FlattenedIllustrationResult {
  polylines: Vec3[][];
  totalVertices: number;
  truncated: boolean;
}

/**
 * Flatten a VectorIllustration onto the celestial sphere with scale/rotation,
 * de Casteljau quadratic subdivision, curvature splitting, domain clipping, and vertex cap (spec 7.4, 7.5).
 */
export function buildIllustrationPolylines(
  illustration: VectorIllustration,
  anchor: AnchorData
): FlattenedIllustrationResult {
  const polylines: Vec3[][] = [];
  let totalVertices = 0;
  let truncated = false;

  const pushSegment = (
    p0: [number, number],
    p1: [number, number],
    currentChain: Vec3[],
    lastDomainEnd: { val: [number, number] | null }
  ): Vec3[] => {
    const d0 = logicalToDomainPoint(p0[0], p0[1], anchor);
    const d1 = logicalToDomainPoint(p1[0], p1[1], anchor);
    const clipped = clipDomainSegment(d0, d1, anchor);

    if (!clipped) {
      if (currentChain.length >= 2) {
        polylines.push(currentChain);
      }
      lastDomainEnd.val = null;
      return [];
    }

    const [cx0, cy0, cx1, cy1] = clipped;
    const sameAsPrev =
      lastDomainEnd.val !== null &&
      Math.hypot(cx0 - lastDomainEnd.val[0], cy0 - lastDomainEnd.val[1]) < 1e-7;

    let chain = currentChain;
    if (!sameAsPrev) {
      if (chain.length >= 2) {
        polylines.push(chain);
      }
      if (totalVertices >= MAX_FLATTENED_VERTICES) {
        truncated = true;
        lastDomainEnd.val = null;
        return [];
      }
      chain = [domainPointToSphere(cx0, cy0, anchor)];
      totalVertices++;
    }

    // Bound the projected path, not just the shortest distance between its
    // endpoints: a full revolution has coincident endpoints on the sphere.
    let pathLength: number;
    if (anchor.projection === "aeqd") {
      pathLength = Math.hypot(cx1 - cx0, cy1 - cy0);
    } else if (anchor.projection === "equirectangular") {
      pathLength = (Math.abs(cx1 - cx0) + Math.abs(cy1 - cy0)) * Math.PI / 256;
    } else {
      pathLength = Math.abs(cx1 - cx0) + Math.abs(cy1 - cy0);
    }
    const steps = Math.max(1, Math.ceil(pathLength / ONE_DEG_RAD));

    for (let k = 1; k <= steps; k++) {
      if (totalVertices >= MAX_FLATTENED_VERTICES) {
        truncated = true;
        break;
      }
      const t = k / steps;
      const dx = cx0 + t * (cx1 - cx0);
      const dy = cy0 + t * (cy1 - cy0);
      chain.push(domainPointToSphere(dx, dy, anchor));
      totalVertices++;
    }

    lastDomainEnd.val = [cx1, cy1];
    return chain;
  };

  const subdivideQuadratic = (
    p0: [number, number],
    p1: [number, number],
    p2: [number, number],
    depth: number,
    outSegments: Array<[[number, number], [number, number]]>
  ) => {
    // Midpoint deviation in logical coordinates
    const mx = 0.25 * p0[0] + 0.5 * p1[0] + 0.25 * p2[0];
    const my = 0.25 * p0[1] + 0.5 * p1[1] + 0.25 * p2[1];
    const lx = 0.5 * (p0[0] + p2[0]);
    const ly = 0.5 * (p0[1] + p2[1]);
    const flatErr = Math.hypot(mx - lx, my - ly);

    // Check spherical angle between endpoints when within domain
    let sphereAngle = 0;
    const d0 = logicalToDomainPoint(p0[0], p0[1], anchor);
    const d2 = logicalToDomainPoint(p2[0], p2[1], anchor);
    const s0 = domainPointToSphere(d0[0], d0[1], anchor);
    const s2 = domainPointToSphere(d2[0], d2[1], anchor);
    sphereAngle = Math.acos(clamp(dot3(s0, s2), -1, 1));

    if (depth >= MAX_BEZIER_DEPTH || (flatErr <= 0.5 && sphereAngle <= ONE_DEG_RAD)) {
      if (depth >= MAX_BEZIER_DEPTH && (flatErr > 0.5 || sphereAngle > ONE_DEG_RAD)) {
        truncated = true;
      }
      outSegments.push([p0, p2]);
      return;
    }

    // de Casteljau split at t = 0.5
    const q0: [number, number] = [0.5 * (p0[0] + p1[0]), 0.5 * (p0[1] + p1[1])];
    const q1: [number, number] = [0.5 * (p1[0] + p2[0]), 0.5 * (p1[1] + p2[1])];
    const r: [number, number] = [0.5 * (q0[0] + q1[0]), 0.5 * (q0[1] + q1[1])];
    subdivideQuadratic(p0, q0, r, depth + 1, outSegments);
    subdivideQuadratic(r, q1, p2, depth + 1, outSegments);
  };

  for (const path of illustration.paths) {
    if (truncated) break;
    const cmds = path.commands;
    if (cmds.length === 0 || cmds[0]![0] !== "M") continue;

    let startPt = transformLogicalPoint(cmds[0]![1], cmds[0]![2], anchor.scale, anchor.rotation);
    let curPt = startPt;
    let chain: Vec3[] = [];
    const lastDomainEnd: { val: [number, number] | null } = { val: null };

    for (let i = 1; i < cmds.length; i++) {
      if (truncated) break;
      const cmd = cmds[i]!;
      if (cmd[0] === "L") {
        const nextPt = transformLogicalPoint(cmd[1], cmd[2], anchor.scale, anchor.rotation);
        chain = pushSegment(curPt, nextPt, chain, lastDomainEnd);
        curPt = nextPt;
      } else if (cmd[0] === "Q") {
        const ctrlPt = transformLogicalPoint(cmd[1], cmd[2], anchor.scale, anchor.rotation);
        const endPt = transformLogicalPoint(cmd[3], cmd[4], anchor.scale, anchor.rotation);
        const segs: Array<[[number, number], [number, number]]> = [];
        subdivideQuadratic(curPt, ctrlPt, endPt, 0, segs);
        for (const [sp0, sp1] of segs) {
          if (truncated) break;
          chain = pushSegment(sp0, sp1, chain, lastDomainEnd);
        }
        curPt = endPt;
      } else if (cmd[0] === "Z") {
        if (Math.hypot(curPt[0] - startPt[0], curPt[1] - startPt[1]) > 1e-6) {
          chain = pushSegment(curPt, startPt, chain, lastDomainEnd);
        }
        curPt = startPt;
      }
    }

    if (chain.length >= 2) {
      polylines.push(chain);
    }
  }

  return { polylines, totalVertices, truncated };
}
