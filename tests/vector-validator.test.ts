import { describe, expect, it } from "vitest";
import {
  extractPartialNameMotif,
  stripSingleJsonFence,
  validateAnchorData,
  validateGenerationOutput,
  validateIllustration,
} from "../src/shared/vector-validator";
import { CANIS_MINOR_ILLUSTRATION } from "../src/shared/types";

describe("Vector Validator & JSON fence preprocessing (AI-02, AI-03)", () => {
  it("accepts valid vector-path-v1 illustration and full generation output", () => {
    const res = validateGenerationOutput({
      name: "眠るきつね座",
      motif: "体を丸めて眠っている狐",
      illustration: CANIS_MINOR_ILLUSTRATION,
    });
    expect(res.ok).toBe(true);
    expect(res.value?.name).toBe("眠るきつね座");
  });

  it("strips single outer JSON markdown fence and rejects prose outside fence", () => {
    const fenced = '```json\n{"name":"山座","motif":"二つの峰","illustration":{"format":"vector-path-v1","paths":[{"commands":[["M",10,10],["L",100,100]]}]}}\n```';
    const stripped = stripSingleJsonFence(fenced);
    expect(() => JSON.parse(stripped)).not.toThrow();
    expect(validateGenerationOutput(JSON.parse(stripped)).ok).toBe(true);

    const withProse = 'はい、生成しました。\n```json\n{"a":1}\n```';
    expect(() => JSON.parse(stripSingleJsonFence(withProse))).toThrow();

    const doubleFence = '```json\n{"a":1}\n```\n```json\n{"b":2}\n```';
    expect(() => JSON.parse(stripSingleJsonFence(doubleFence))).toThrow();
  });

  it("rejects C command, M in middle, Z in middle, and degenerate M+Z path", () => {
    const withC = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["C", 20, 20, 30, 30, 40, 40]] }],
    };
    expect(validateIllustration(withC).ok).toBe(false);

    const midM = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["L", 20, 20], ["M", 30, 30], ["L", 40, 40]] }],
    };
    expect(validateIllustration(midM).ok).toBe(false);

    const midZ = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["L", 20, 20], ["Z"], ["L", 30, 30]] }],
    };
    expect(validateIllustration(midZ).ok).toBe(false);

    const degenerateMZ = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["Z"]] }],
    };
    expect(validateIllustration(degenerateMZ).ok).toBe(false);

    const degenerateZeroL = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["L", 10, 10]] }],
    };
    expect(validateIllustration(degenerateZeroL).ok).toBe(false);
  });

  it("rejects unknown keys, non-integer/out-of-range coords, >128 commands, control chars, missing 座", () => {
    const unknownKey = {
      name: "山座",
      motif: "山",
      illustration: CANIS_MINOR_ILLUSTRATION,
      extra: 1,
    };
    expect(validateGenerationOutput(unknownKey).ok).toBe(false);

    const floatCoord = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10.5, 10], ["L", 20, 20]] }],
    };
    expect(validateIllustration(floatCoord).ok).toBe(false);

    const outOfRange = {
      format: "vector-path-v1",
      paths: [{ commands: [["M", 10, 10], ["L", 513, 20]] }],
    };
    expect(validateIllustration(outOfRange).ok).toBe(false);

    // 129 total commands across 3 paths
    const cmds64 = [["M", 0, 0], ...Array.from({ length: 63 }, (_, i) => ["L", (i + 1) * 5, 10])];
    const tooManyCmds = {
      format: "vector-path-v1",
      paths: [
        { commands: cmds64 },
        { commands: cmds64 },
        { commands: [["M", 0, 0], ["L", 10, 10]] },
      ],
    };
    expect(validateIllustration(tooManyCmds).ok).toBe(false);

    expect(
      validateGenerationOutput({
        name: "山の絵", // missing trailing 座
        motif: "山",
        illustration: CANIS_MINOR_ILLUSTRATION,
      }).ok
    ).toBe(false);

    expect(
      validateGenerationOutput({
        name: "山\n座", // control char
        motif: "山",
        illustration: CANIS_MINOR_ILLUSTRATION,
      }).ok
    ).toBe(false);
  });

  it("extracts partial name and motif when illustration is invalid (AI-03)", () => {
    const partial = extractPartialNameMotif({
      name: "夜空の船座",
      motif: "星を渡る帆船",
      illustration: { format: "vector-path-v1", paths: [] },
    });
    expect(partial).toEqual({ name: "夜空の船座", motif: "星を渡る帆船" });

    const badPartial = extractPartialNameMotif({
      name: "Invalid",
      motif: "ok",
      illustration: {},
    });
    expect(badPartial).toBeNull();
  });

  it("validates AnchorData constraints strictly", () => {
    const valid = validateAnchorData({
      projection: "aeqd",
      center: [0, 0, 1],
      basis_u: [1, 0, 0],
      basis_v: [0, 1, 0],
      bounds: { cx: 0, cy: 0, size: 0.4 },
      scale: 1.0,
      rotation: 0.0,
    });
    expect(valid.ok).toBe(true);

    const leftHanded = validateAnchorData({
      projection: "aeqd",
      center: [0, 0, 1],
      basis_u: [0, 1, 0],
      basis_v: [1, 0, 0], // u x v = -c
      bounds: { cx: 0, cy: 0, size: 0.4 },
      scale: 1.0,
      rotation: 0.0,
    });
    expect(leftHanded.ok).toBe(false);
  });
});
