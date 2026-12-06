import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ConstellationIndex } from "../src/shared/constellation-matcher";
import type {
  CatalogManifest,
  ExistingConstellationDef,
  ExistingIllustrationEntry,
  StarRecord,
} from "../src/shared/types";
import { validateAnchorData, validateIllustration } from "../src/shared/vector-validator";

const DATA_DIR = join(process.cwd(), "public", "data");

describe("Generated catalog assets integrity", () => {
  const stars = JSON.parse(readFileSync(join(DATA_DIR, "stars.v1.json"), "utf-8")) as StarRecord[];
  const constellations = JSON.parse(
    readFileSync(join(DATA_DIR, "constellations.v1.json"), "utf-8")
  ) as ExistingConstellationDef[];
  const illustrations = JSON.parse(
    readFileSync(join(DATA_DIR, "existing-illustrations.v1.json"), "utf-8")
  ) as ExistingIllustrationEntry[];
  const manifest = JSON.parse(
    readFileSync(join(DATA_DIR, "manifest.v1.json"), "utf-8")
  ) as CatalogManifest;

  it("exports HYG v4.1 stars without Sol and with valid finite fields", () => {
    expect(stars.length).toBeGreaterThan(8000);
    const starMap = new Map<string, StarRecord>();
    for (const s of stars) {
      expect(s.name).not.toBe("Sol");
      expect(Number.isFinite(s.ra)).toBe(true);
      expect(s.ra).toBeGreaterThanOrEqual(0);
      expect(s.ra).toBeLessThan(360);
      expect(Number.isFinite(s.dec)).toBe(true);
      expect(s.dec).toBeGreaterThanOrEqual(-90);
      expect(s.dec).toBeLessThanOrEqual(90);
      expect(Number.isFinite(s.magnitude)).toBe(true);
      expect(Number.isFinite(s.color_index)).toBe(true);
      expect(starMap.has(s.id)).toBe(false);
      starMap.set(s.id, s);
    }

    // All constellation stars must resolve in stars.v1.json
    for (const c of constellations) {
      expect(c.edges.length).toBeGreaterThanOrEqual(2);
      for (const sid of c.stars) {
        expect(starMap.has(sid)).toBe(true);
      }
    }
  });

  it("validates every existing constellation illustration and anchor", () => {
    expect(illustrations.some((e) => e.key === "CMi_SPECIAL")).toBe(true);
    for (const entry of illustrations) {
      const iv = validateIllustration(entry.illustration);
      expect(iv.ok).toBe(true);
      if (entry.type === "existing") {
        expect(entry.anchor).not.toBeNull();
        const av = validateAnchorData(entry.anchor);
        expect(av.ok).toBe(true);
      }
    }
  });

  it("matches Orion (Ori) and overrides 1-edge constellations (e.g. CMi, Equ) with Canis Minor", () => {
    const index = new ConstellationIndex(constellations);
    const ori = constellations.find((c) => c.abbr === "Ori");
    expect(ori).toBeDefined();
    const res = index.match(ori!.edges);
    expect(res.kind).toBe("existing");
    if (res.kind === "existing") {
      expect(res.def.abbr).toBe("Ori");
      expect(res.def.name).toBe("オリオン座");
    }

    // CMi has 1 edge in Stellarium modern -> should return canis_minor special case
    expect(constellations.find((c) => c.abbr === "CMi")).toBeUndefined();
    const cmiRes = index.match([["hip:37279", "hip:36188"]]);
    expect(cmiRes.kind).toBe("canis_minor");
  });

  it("has SHA-256 manifest hashes for all generated files", () => {
    expect(manifest.files["stars.v1.json"]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.files["constellations.v1.json"]?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.files["existing-illustrations.v1.json"]?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
