import { compareEdges } from "../shared/graph";
import type { ConstellationRecord, Edge, StarRecord } from "../shared/types";

export const DRAG_THRESHOLD_PX = 6;
export const STAR_RADIUS_MOUSE_PX = 12;
export const STAR_RADIUS_TOUCH_PX = 24;
export const LINE_DIST_MOUSE_PX = 10;
export const LINE_DIST_TOUCH_PX = 20;

export interface ScreenSegment2D {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

/** Use the same visibility switches as the renderer when selecting a constellation. */
export function visiblePolylines<T>(
  lines: readonly T[],
  illustrations: readonly T[],
  showLines: boolean,
  showIllustrations: boolean
): T[] {
  return [...(showLines ? lines : []), ...(showIllustrations ? illustrations : [])];
}

export function pointToSegmentDistance(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - x1, py - y1);
  }
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  const projX = x1 + t * dx;
  const projY = y1 + t * dy;
  return Math.hypot(px - projX, py - projY);
}

export function getHitRadii(pointerType: string): { starRadiusPx: number; lineDistPx: number } {
  const isTouch = pointerType === "touch";
  return {
    starRadiusPx: isTouch ? STAR_RADIUS_TOUCH_PX : STAR_RADIUS_MOUSE_PX,
    lineDistPx: isTouch ? LINE_DIST_TOUCH_PX : LINE_DIST_MOUSE_PX,
  };
}

export function findNearestStar(
  x: number,
  y: number,
  maxRadiusPx: number,
  viewportW: number,
  viewportH: number,
  stars: readonly StarRecord[],
  projectStar: (star: StarRecord) => { x: number; y: number } | null
): StarRecord | null {
  let bestStar: StarRecord | null = null;
  let bestDist = maxRadiusPx;

  for (let i = 0; i < stars.length; i++) {
    const star = stars[i]!;
    const pt = projectStar(star);
    if (!pt) continue;
    if (
      pt.x < -maxRadiusPx ||
      pt.x > viewportW + maxRadiusPx ||
      pt.y < -maxRadiusPx ||
      pt.y > viewportH + maxRadiusPx
    ) {
      continue;
    }
    const dist = Math.hypot(pt.x - x, pt.y - y);
    if (dist <= bestDist) {
      if (dist < bestDist || (bestStar !== null && star.id < bestStar.id)) {
        bestDist = dist;
        bestStar = star;
      }
    }
  }
  return bestStar;
}

export function findNearestEditingEdge(
  x: number,
  y: number,
  maxDistPx: number,
  edges: readonly Edge[],
  getEdgeScreenSegments: (edge: Edge) => ScreenSegment2D[]
): Edge | null {
  let bestEdge: Edge | null = null;
  let bestDist = maxDistPx;

  for (const edge of edges) {
    const segs = getEdgeScreenSegments(edge);
    let minSegDist = Infinity;
    for (const s of segs) {
      const d = pointToSegmentDistance(x, y, s.x1, s.y1, s.x2, s.y2);
      if (d < minSegDist) minSegDist = d;
    }
    if (minSegDist <= bestDist) {
      if (
        Math.abs(minSegDist - bestDist) <= 1e-6 &&
        bestEdge !== null &&
        compareEdges(edge, bestEdge) >= 0
      ) {
        continue;
      }
      bestDist = minSegDist;
      bestEdge = edge;
    }
  }
  return bestEdge;
}

/**
 * Find all visible constellations hit within maxDistPx, ordered front-to-back matching caller list.
 */
export function findHitConstellations(
  x: number,
  y: number,
  maxDistPx: number,
  orderedVisibleRecords: readonly ConstellationRecord[],
  getConstellationScreenSegments: (record: ConstellationRecord) => ScreenSegment2D[]
): ConstellationRecord[] {
  const hits: ConstellationRecord[] = [];
  for (const rec of orderedVisibleRecords) {
    if (!rec.visible) continue;
    const segs = getConstellationScreenSegments(rec);
    let hit = false;
    for (const s of segs) {
      if (pointToSegmentDistance(x, y, s.x1, s.y1, s.x2, s.y2) <= maxDistPx) {
        hit = true;
        break;
      }
    }
    if (hit) {
      hits.push(rec);
    }
  }
  return hits;
}
