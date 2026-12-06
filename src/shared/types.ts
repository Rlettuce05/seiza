export type StarID = `hip:${number}` | `hyg41:${number}`;

export interface StarRecord {
  id: StarID;
  name: string | null;
  ra: number; // degrees [0, 360)
  dec: number; // degrees [-90, 90]
  magnitude: number;
  color_index: number;
}

export type Edge = [StarID, StarID];

export interface Graph {
  stars: StarID[];
  edges: Edge[];
}

export type VectorCommand =
  | ["M", number, number]
  | ["L", number, number]
  | ["Q", number, number, number, number]
  | ["Z"];

export interface VectorPath {
  commands: VectorCommand[];
}

export interface VectorIllustration {
  format: "vector-path-v1";
  paths: VectorPath[];
}

export type ProjectionType = "aeqd" | "equirectangular" | "canis_arc";

export type Vec3 = [number, number, number];

export interface AnchorBounds {
  cx: number;
  cy: number;
  size: number;
}

export interface AnchorData {
  projection: ProjectionType;
  center: Vec3;
  basis_u: Vec3;
  basis_v: Vec3;
  bounds: AnchorBounds;
  scale: number;
  rotation: number;
}

export type ConstellationType = "existing" | "generated" | "canis_minor";

export type ShareState =
  | "PRIVATE"
  | "PUBLISHING"
  | "PUBLISHED"
  | "SHARE_ERROR"
  | "REVOKED";

export interface ConstellationRecord {
  id: string; // 26-char Crockford Base32 ULID
  name: string;
  motif: string;
  type: ConstellationType;
  stars: StarID[];
  edges: Edge[];
  illustration: VectorIllustration;
  anchor: AnchorData;
  visible: boolean;
  created_at: string;
  parent_share_id: string | null;
  source_share_id: string | null;
  share_state: ShareState;
  share_id: string | null;
  catalog_version: string;
  schema_version: 2;
}

export interface PublicConstellation {
  share_id: string; // 22-char Base64URL
  name: string;
  motif: string;
  type: ConstellationType;
  stars: StarID[];
  edges: Edge[];
  illustration: VectorIllustration;
  anchor: AnchorData;
  published_at: string;
  parent_share_id: string | null;
  catalog_version: string;
  schema_version: 2;
}

export interface ExistingConstellationDef {
  abbr: string;
  name: string;
  motif: string;
  stars: StarID[];
  edges: Edge[];
}

export interface ExistingIllustrationEntry {
  key: string; // IAU 3-letter abbr or "CMi_SPECIAL"
  type: "existing" | "canis_minor";
  name: string;
  motif: string;
  illustration: VectorIllustration;
  anchor: AnchorData | null; // null for dynamic canis_minor
}

export type JobStatus =
  | "QUEUED"
  | "INTERPRETING"
  | "COMPLETED"
  | "ERROR"
  | "CANCELLED"
  | "EXPIRED";

export interface ApiError {
  error: {
    code: string;
    message: string;
    retry_after_seconds: number | null;
  };
}

export interface GenerationOutput {
  name: string;
  motif: string;
  illustration: VectorIllustration;
}

export interface CatalogManifest {
  catalog_version: string;
  generated_at: string;
  sources: {
    hyg: {
      version: string;
      commit: string;
      license: string;
      url: string;
    };
    stellarium: {
      skyculture: string;
      commit: string;
      license: string;
      url: string;
    };
  };
  files: Record<string, { sha256: string; bytes: number }>;
}

export const CATALOG_VERSION = "hyg-v4.1-20261206";
export const SCHEMA_VERSION = 2 as const;

export const MAX_EDGES = 512;
export const MAX_LOCAL_CONSTELLATIONS = 500;
export const MAX_UNDO_STEPS = 100;
export const MAX_PATHS = 24;
export const MAX_COMMANDS_PER_PATH = 64;
export const MAX_TOTAL_COMMANDS = 128;
export const MAX_ILLUSTRATION_BYTES = 32768;
export const MAX_FLATTENED_VERTICES = 8192;
export const MAX_BEZIER_DEPTH = 12;

export const CANIS_MINOR_NAME = "こいぬ座";
export const CANIS_MINOR_MOTIF = "小さな犬";

export const CANIS_MINOR_ILLUSTRATION: VectorIllustration = {
  format: "vector-path-v1",
  paths: [
    {
      commands: [
        ["M", 128, 256],
        ["L", 170, 215],
        ["L", 230, 220],
        ["L", 310, 210],
        ["L", 355, 175],
        ["L", 384, 195],
        ["L", 365, 225],
        ["L", 384, 256],
      ],
    },
    {
      commands: [
        ["M", 170, 215],
        ["L", 145, 185],
        ["L", 165, 200],
      ],
    },
    {
      commands: [
        ["M", 230, 220],
        ["L", 215, 285],
        ["L", 205, 310],
      ],
    },
    {
      commands: [
        ["M", 310, 210],
        ["L", 325, 285],
        ["L", 335, 310],
      ],
    },
    {
      commands: [
        ["M", 128, 256],
        ["Q", 105, 245, 92, 225],
      ],
    },
  ],
};
