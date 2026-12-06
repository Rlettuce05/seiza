import { areEdgeSetsEqual, edgesSignature } from "./graph";
import {
  CANIS_MINOR_ILLUSTRATION,
  CANIS_MINOR_MOTIF,
  CANIS_MINOR_NAME,
  type Edge,
  type ExistingConstellationDef,
  type VectorIllustration,
} from "./types";

export type MatchResult =
  | { kind: "empty" }
  | {
      kind: "canis_minor";
      name: string;
      motif: string;
      illustration: VectorIllustration;
    }
  | {
      kind: "existing";
      def: ExistingConstellationDef;
    }
  | { kind: "unknown" };

export class ConstellationIndex {
  private readonly bySignature = new Map<string, ExistingConstellationDef>();
  private readonly defs: ExistingConstellationDef[];

  constructor(defs: readonly ExistingConstellationDef[]) {
    // Sort by IAU 3-letter abbr lexicographically so first match wins deterministically (spec 5.3)
    this.defs = [...defs].sort((a, b) => (a.abbr < b.abbr ? -1 : a.abbr > b.abbr ? 1 : 0));
    for (const def of this.defs) {
      const sig = edgesSignature(def.edges).join(",");
      if (!this.bySignature.has(sig)) {
        this.bySignature.set(sig, def);
      }
    }
  }

  match(edges: readonly Edge[]): MatchResult {
    if (edges.length === 0) {
      return { kind: "empty" };
    }
    if (edges.length === 1) {
      return {
        kind: "canis_minor",
        name: CANIS_MINOR_NAME,
        motif: CANIS_MINOR_MOTIF,
        illustration: CANIS_MINOR_ILLUSTRATION,
      };
    }
    const sig = edgesSignature(edges).join(",");
    const exact = this.bySignature.get(sig);
    if (exact) {
      return { kind: "existing", def: exact };
    }
    return { kind: "unknown" };
  }
}

export function matchConstellation(
  edges: readonly Edge[],
  existingDefs: readonly ExistingConstellationDef[]
): MatchResult {
  if (edges.length === 0) {
    return { kind: "empty" };
  }
  if (edges.length === 1) {
    return {
      kind: "canis_minor",
      name: CANIS_MINOR_NAME,
      motif: CANIS_MINOR_MOTIF,
      illustration: CANIS_MINOR_ILLUSTRATION,
    };
  }
  const sortedDefs = [...existingDefs].sort((a, b) =>
    a.abbr < b.abbr ? -1 : a.abbr > b.abbr ? 1 : 0
  );
  for (const def of sortedDefs) {
    if (areEdgeSetsEqual(edges, def.edges)) {
      return { kind: "existing", def };
    }
  }
  return { kind: "unknown" };
}
