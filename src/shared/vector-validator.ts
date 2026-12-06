import {
  MAX_COMMANDS_PER_PATH,
  MAX_ILLUSTRATION_BYTES,
  MAX_PATHS,
  MAX_TOTAL_COMMANDS,
  type AnchorData,
  type GenerationOutput,
  type VectorCommand,
  type VectorIllustration,
  type VectorPath,
} from "./types";

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;
const TEXT_ENCODER = new TextEncoder();

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  error?: string;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const keys = Object.keys(obj);
  for (const k of keys) {
    if (!allowed.includes(k)) return false;
  }
  return true;
}

function isValidCoord(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 512;
}

function codePointLength(s: string): number {
  return Array.from(s).length;
}

export function isValidName(name: unknown): name is string {
  if (typeof name !== "string") return false;
  if (CONTROL_CHAR_RE.test(name)) return false;
  const len = codePointLength(name);
  if (len < 2 || len > 40) return false;
  return name.endsWith("座");
}

export function isValidMotif(motif: unknown): motif is string {
  if (typeof motif !== "string") return false;
  if (CONTROL_CHAR_RE.test(motif)) return false;
  const len = codePointLength(motif);
  return len >= 1 && len <= 120;
}

/**
 * Strip only a single outer Markdown JSON code fence if present.
 * Any prose outside the fence causes JSON.parse to fail later (per spec 6.4).
 */
export function stripSingleJsonFence(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("```") && trimmed.endsWith("```") && trimmed.length >= 6) {
    const withoutStart = trimmed.replace(/^```(?:json)?\s*/, "");
    return withoutStart.replace(/\s*```$/, "").trim();
  }
  return trimmed;
}

export function validateIllustration(input: unknown): ValidationResult<VectorIllustration> {
  if (!isPlainObject(input)) {
    return { ok: false, error: "illustration must be an object" };
  }
  if (!hasOnlyKeys(input, ["format", "paths"])) {
    return { ok: false, error: "illustration contains unknown keys" };
  }
  if (input.format !== "vector-path-v1") {
    return { ok: false, error: "illustration.format must be vector-path-v1" };
  }
  if (!Array.isArray(input.paths)) {
    return { ok: false, error: "illustration.paths must be an array" };
  }
  if (input.paths.length < 1 || input.paths.length > MAX_PATHS) {
    return { ok: false, error: `illustration.paths count must be 1..${MAX_PATHS}` };
  }

  let totalCommands = 0;
  const validatedPaths: VectorPath[] = [];

  for (let pIdx = 0; pIdx < input.paths.length; pIdx++) {
    const p = input.paths[pIdx];
    if (!isPlainObject(p)) {
      return { ok: false, error: `paths[${pIdx}] must be an object` };
    }
    if (!hasOnlyKeys(p, ["commands"])) {
      return { ok: false, error: `paths[${pIdx}] contains unknown keys` };
    }
    if (!Array.isArray(p.commands)) {
      return { ok: false, error: `paths[${pIdx}].commands must be an array` };
    }
    if (p.commands.length < 2 || p.commands.length > MAX_COMMANDS_PER_PATH) {
      return { ok: false, error: `paths[${pIdx}].commands length must be 2..${MAX_COMMANDS_PER_PATH}` };
    }

    totalCommands += p.commands.length;
    if (totalCommands > MAX_TOTAL_COMMANDS) {
      return { ok: false, error: `Total commands exceed ${MAX_TOTAL_COMMANDS}` };
    }

    const first = p.commands[0];
    if (!Array.isArray(first) || first.length !== 3 || first[0] !== "M" || !isValidCoord(first[1]) || !isValidCoord(first[2])) {
      return { ok: false, error: `paths[${pIdx}].commands[0] must be ["M", x, y]` };
    }

    let curX = first[1];
    let curY = first[2];
    let hasNonDegenerateSegment = false;
    const cmds: VectorCommand[] = [["M", curX, curY]];

    for (let cIdx = 1; cIdx < p.commands.length; cIdx++) {
      const cmd = p.commands[cIdx];
      if (!Array.isArray(cmd) || cmd.length === 0) {
        return { ok: false, error: `paths[${pIdx}].commands[${cIdx}] invalid` };
      }

      const op = cmd[0];
      if (op === "L") {
        if (cmd.length !== 3 || !isValidCoord(cmd[1]) || !isValidCoord(cmd[2])) {
          return { ok: false, error: `paths[${pIdx}].commands[${cIdx}] invalid L` };
        }
        const x = cmd[1];
        const y = cmd[2];
        if (x !== curX || y !== curY) {
          hasNonDegenerateSegment = true;
        }
        curX = x;
        curY = y;
        cmds.push(["L", x, y]);
      } else if (op === "Q") {
        if (
          cmd.length !== 5 ||
          !isValidCoord(cmd[1]) ||
          !isValidCoord(cmd[2]) ||
          !isValidCoord(cmd[3]) ||
          !isValidCoord(cmd[4])
        ) {
          return { ok: false, error: `paths[${pIdx}].commands[${cIdx}] invalid Q` };
        }
        const cx = cmd[1];
        const cy = cmd[2];
        const x = cmd[3];
        const y = cmd[4];
        if (cx !== curX || cy !== curY || x !== curX || y !== curY) {
          hasNonDegenerateSegment = true;
        }
        curX = x;
        curY = y;
        cmds.push(["Q", cx, cy, x, y]);
      } else if (op === "Z") {
        if (cmd.length !== 1 || cIdx !== p.commands.length - 1) {
          return { ok: false, error: `paths[${pIdx}].commands[${cIdx}] Z must be last and length 1` };
        }
        cmds.push(["Z"]);
      } else {
        return { ok: false, error: `paths[${pIdx}].commands[${cIdx}] unsupported command ${String(op)}` };
      }
    }

    if (!hasNonDegenerateSegment) {
      return { ok: false, error: `paths[${pIdx}] has no non-degenerate drawing segment` };
    }

    validatedPaths.push({ commands: cmds });
  }

  const normalized: VectorIllustration = {
    format: "vector-path-v1",
    paths: validatedPaths,
  };
  const byteLen = TEXT_ENCODER.encode(JSON.stringify(normalized)).byteLength;
  if (byteLen > MAX_ILLUSTRATION_BYTES) {
    return { ok: false, error: `Illustration exceeds ${MAX_ILLUSTRATION_BYTES} bytes` };
  }

  return { ok: true, value: normalized };
}

export function validateGenerationOutput(input: unknown): ValidationResult<GenerationOutput> {
  if (!isPlainObject(input)) {
    return { ok: false, error: "Output must be a JSON object" };
  }
  if (!hasOnlyKeys(input, ["name", "motif", "illustration"])) {
    return { ok: false, error: "Output contains unknown keys" };
  }
  const serializedBytes = TEXT_ENCODER.encode(JSON.stringify(input)).byteLength;
  if (serializedBytes > MAX_ILLUSTRATION_BYTES) {
    return { ok: false, error: `Output exceeds ${MAX_ILLUSTRATION_BYTES} bytes` };
  }
  if (!isValidName(input.name)) {
    return { ok: false, error: "Invalid constellation name" };
  }
  if (!isValidMotif(input.motif)) {
    return { ok: false, error: "Invalid constellation motif" };
  }
  const illusRes = validateIllustration(input.illustration);
  if (!illusRes.ok || !illusRes.value) {
    return { ok: false, error: illusRes.error ?? "Invalid illustration" };
  }
  return {
    ok: true,
    value: {
      name: input.name,
      motif: input.motif,
      illustration: illusRes.value,
    },
  };
}

/**
 * Extract valid name and motif as partial fallback when illustration fails validation (spec 6.6).
 */
export function extractPartialNameMotif(input: unknown): { name: string; motif: string } | null {
  if (!isPlainObject(input)) return null;
  if (!hasOnlyKeys(input, ["name", "motif", "illustration"])) return null;
  if (!isValidName(input.name) || !isValidMotif(input.motif)) return null;
  return { name: input.name, motif: input.motif };
}

function isVec3(v: unknown): v is [number, number, number] {
  return (
    Array.isArray(v) &&
    v.length === 3 &&
    typeof v[0] === "number" &&
    typeof v[1] === "number" &&
    typeof v[2] === "number" &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Number.isFinite(v[2])
  );
}

export function validateAnchorData(input: unknown): ValidationResult<AnchorData> {
  if (!isPlainObject(input)) {
    return { ok: false, error: "anchor must be an object" };
  }
  if (!hasOnlyKeys(input, ["projection", "center", "basis_u", "basis_v", "bounds", "scale", "rotation"])) {
    return { ok: false, error: "anchor contains unknown keys" };
  }
  const proj = input.projection;
  if (proj !== "aeqd" && proj !== "equirectangular" && proj !== "canis_arc") {
    return { ok: false, error: "Invalid projection type" };
  }
  if (!isVec3(input.center) || !isVec3(input.basis_u) || !isVec3(input.basis_v)) {
    return { ok: false, error: "Invalid basis vectors" };
  }
  const c = input.center;
  const u = input.basis_u;
  const v = input.basis_v;

  const norm = (a: [number, number, number]) => Math.hypot(a[0], a[1], a[2]);
  const dot = (a: [number, number, number], b: [number, number, number]) =>
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  const eps = 1e-6;
  if (Math.abs(norm(c) - 1) > eps || Math.abs(norm(u) - 1) > eps || Math.abs(norm(v) - 1) > eps) {
    return { ok: false, error: "Basis vectors must be unit length" };
  }
  if (Math.abs(dot(u, v)) > eps || Math.abs(dot(u, c)) > eps || Math.abs(dot(v, c)) > eps) {
    return { ok: false, error: "Basis vectors must be mutually orthogonal" };
  }
  const cross: [number, number, number] = [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
  const crossErr = Math.hypot(cross[0] - c[0], cross[1] - c[1], cross[2] - c[2]);
  if (crossErr > eps) {
    return { ok: false, error: "Basis must satisfy u x v = c" };
  }

  if (!isPlainObject(input.bounds) || !hasOnlyKeys(input.bounds, ["cx", "cy", "size"])) {
    return { ok: false, error: "Invalid bounds object" };
  }
  const { cx, cy, size } = input.bounds;
  if (
    typeof cx !== "number" ||
    typeof cy !== "number" ||
    typeof size !== "number" ||
    !Number.isFinite(cx) ||
    !Number.isFinite(cy) ||
    !Number.isFinite(size)
  ) {
    return { ok: false, error: "Bounds fields must be finite numbers" };
  }
  if (size <= 0 || size > 2 * Math.PI + 1e-9) {
    return { ok: false, error: "bounds.size out of range (0, 2pi]" };
  }
  if (cx < -Math.PI - 1e-9 || cx > Math.PI + 1e-9 || cy < -Math.PI - 1e-9 || cy > Math.PI + 1e-9) {
    return { ok: false, error: "bounds.cx/cy out of range [-pi, pi]" };
  }

  if (typeof input.scale !== "number" || !Number.isFinite(input.scale) || input.scale < 0.25 || input.scale > 4.0) {
    return { ok: false, error: "scale out of range [0.25, 4]" };
  }
  if (
    typeof input.rotation !== "number" ||
    !Number.isFinite(input.rotation) ||
    input.rotation < -Math.PI ||
    input.rotation >= Math.PI
  ) {
    return { ok: false, error: "rotation out of range [-pi, pi)" };
  }

  if (proj === "aeqd") {
    const cornerDist = Math.hypot(Math.abs(cx) + 0.5 * size, Math.abs(cy) + 0.5 * size);
    const limit = Math.PI - Math.PI / 180;
    if (!(cornerDist < limit)) {
      return { ok: false, error: "aeqd initial corner distance exceeds pi - 1 deg" };
    }
  }

  return {
    ok: true,
    value: {
      projection: proj,
      center: [c[0], c[1], c[2]],
      basis_u: [u[0], u[1], u[2]],
      basis_v: [v[0], v[1], v[2]],
      bounds: { cx, cy, size },
      scale: input.scale,
      rotation: input.rotation,
    },
  };
}
