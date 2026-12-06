import { IDBFactory } from "fake-indexeddb";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { generateBase64Url128, generateBase64Url256 } from "../src/shared/ids";
import { generateUlid } from "../src/shared/graph";
import {
  CANIS_MINOR_ILLUSTRATION,
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ConstellationRecord,
  type Edge,
  type StarRecord,
} from "../src/shared/types";
import {
  exportConstellationsBackupJson,
  exportShareTokensBackupJson,
  importConstellationsBackupJson,
  importShareTokensBackupJson,
} from "../src/storage/backup";
import {
  IndexedDBConstellationRepository,
  IndexedDBStore,
} from "../src/storage/indexeddb";
import { InMemoryConstellationRepository } from "../src/storage/constellation-repo";

const catalog = { version: CATALOG_VERSION, starIds: new Set(["hip:1", "hip:2", "hip:3"]) };

function makeRecord(id = "01JEB8X9K2M4N6P8Q0R2S4T6V8"): ConstellationRecord {
  return {
    id,
    name: "眠るきつね座",
    motif: "体を丸めて眠っている狐",
    type: "generated",
    stars: ["hip:1", "hip:2", "hip:3"],
    edges: [
      ["hip:1", "hip:2"],
      ["hip:2", "hip:3"],
    ],
    illustration: structuredClone(CANIS_MINOR_ILLUSTRATION),
    anchor: {
      projection: "aeqd",
      center: [1, 0, 0],
      basis_u: [0, 1, 0],
      basis_v: [0, 0, 1],
      bounds: { cx: 0, cy: 0, size: 0.42 },
      scale: 1,
      rotation: 0,
    },
    visible: true,
    created_at: "2026-12-06T03:00:00.000Z",
    parent_share_id: null,
    source_share_id: null,
    share_state: "PUBLISHED",
    share_id: "AAAAAAAAAAAAAAAAAAAAAQ",
    catalog_version: CATALOG_VERSION,
    schema_version: SCHEMA_VERSION,
  };
}

describe("Separated JSON Backup Export / Import", () => {
  it("exports constellations without secret tokens and reassigns ULID on ID collision", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);

    const shareId = generateBase64Url128();
    const deleteToken = generateBase64Url256();
    await store.putShareToken({
      share_id: shareId,
      delete_token: deleteToken,
      published_at: "2026-12-06T03:00:00.000Z",
    });

    const original = makeRecord();
    await repo.save(original);

    const exported = await exportConstellationsBackupJson(repo);
    // Secret delete_token must NEVER appear in constellations backup
    expect(exported).not.toContain(deleteToken);

    // Import into the same repo -> ID collision assigns new ULID & resets share_state to PRIVATE
    const res = await importConstellationsBackupJson(exported, repo, catalog);
    expect(res.importedCount).toBe(1);
    expect(res.reassignedIdCount).toBe(1);

    const list = await repo.list();
    expect(list).toHaveLength(2);
    const origAfter = list.find((r) => r.id === original.id);
    const copyAfter = list.find((r) => r.id !== original.id);
    expect(origAfter?.share_state).toBe("PUBLISHED");
    expect(copyAfter?.share_state).toBe("PRIVATE");
    expect(copyAfter?.share_id).toBeNull();

    await store.close();
  });

  it("rejects malformed backup schemas, duplicate keys, invalid illustrations, and mismatched stars", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const validExport = JSON.parse(
      await exportConstellationsBackupJson(repo)
    ) as Record<string, unknown>;

    // Unknown top-level key
    await expect(
      importConstellationsBackupJson(JSON.stringify({ ...validExport, extra: 1 }), repo, catalog)
    ).rejects.toThrow();

    // Duplicate JSON key
    await expect(
      importConstellationsBackupJson(
        '{"format":"hoshimusubi-constellations-backup-v2","format":"hoshimusubi-constellations-backup-v2","schema_version":2,"exported_at":"2026-12-06T00:00:00Z","constellations":[]}',
        repo, catalog
      )
    ).rejects.toThrow();

    // Invalid illustration C command
    const badIllus = makeRecord();
    (badIllus.illustration.paths[0]!.commands as unknown[]).push(["C", 1, 2, 3, 4, 5, 6]);
    await expect(
      importConstellationsBackupJson(
        JSON.stringify({ ...validExport, constellations: [badIllus] }),
        repo, catalog
      )
    ).rejects.toThrow();

    // Mismatched stars vs edges
    const badStars = makeRecord();
    badStars.stars = ["hip:1", "hip:2", "hip:999"];
    await expect(
      importConstellationsBackupJson(
        JSON.stringify({ ...validExport, constellations: [badStars] }),
        repo, catalog
      )
    ).rejects.toThrow();

    expect(await repo.count()).toBe(0);
    await store.close();
  });

  it("rejects unknown catalogs and missing stars without importing anything", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const payload = { format: "hoshimusubi-constellations-backup-v2", schema_version: 2, exported_at: "2026-12-06T00:00:00Z", constellations: [makeRecord()] };
    await expect(importConstellationsBackupJson(JSON.stringify({ ...payload, constellations: [{ ...makeRecord(), catalog_version: "unknown" }] }), repo, catalog)).rejects.toThrow("カタログバージョン");
    await expect(importConstellationsBackupJson(JSON.stringify(payload), repo, { ...catalog, starIds: new Set(["hip:1", "hip:2"]) })).rejects.toThrow("存在しない恒星");
    expect(await repo.count()).toBe(0);
    await store.close();
  });

  it("restores a legacy formatted backup above 16 MiB at the 500-star-set limit", async () => {
    const stars = (JSON.parse(readFileSync("public/data/stars.v1.json", "utf8")) as StarRecord[])
      .slice(0, 1024).map((star) => star.id).sort();
    const edges: Edge[] = Array.from({ length: 512 }, (_, i) => [stars[i * 2]!, stars[i * 2 + 1]!]);
    const template = makeRecord();
    const records = Array.from({ length: 500 }, () => ({ ...template, id: generateUlid(), stars, edges }));
    const legacyJson = JSON.stringify({ format: "hoshimusubi-constellations-backup-v2", schema_version: 2, exported_at: "2026-12-06T00:00:00Z", constellations: records }, null, 2);
    expect(new TextEncoder().encode(legacyJson).byteLength).toBeGreaterThan(16 * 1024 * 1024);
    const repo = new InMemoryConstellationRepository();
    const result = await importConstellationsBackupJson(legacyJson, repo, { version: CATALOG_VERSION, starIds: new Set(stars) });
    expect(result.importedCount).toBe(500);
    expect(await repo.count()).toBe(500);
    const exported = await exportConstellationsBackupJson(repo);
    const restored = new InMemoryConstellationRepository();
    expect((await importConstellationsBackupJson(exported, restored, { version: CATALOG_VERSION, starIds: new Set(stars) })).importedCount).toBe(500);
  }, 30000);

  it("rolls back all records if a write fails during import", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const db = await store.open();
    const prototype = Object.getPrototypeOf(db.transaction("constellations").objectStore("constellations")) as IDBObjectStore;
    const originalAdd = prototype.add;
    let writes = 0;
    const spy = vi.spyOn(prototype, "add").mockImplementation(function (this: IDBObjectStore, value, key) {
      if (++writes === 2) throw new Error("simulated write failure");
      return key === undefined ? originalAdd.call(this, value) : originalAdd.call(this, value, key);
    });
    try {
      const payload = { format: "hoshimusubi-constellations-backup-v2", schema_version: 2, exported_at: "2026-12-06T00:00:00Z", constellations: [makeRecord(), makeRecord("01JEB8X9K2M4N6P8Q0R2S4T6V9")] };
      await expect(importConstellationsBackupJson(JSON.stringify(payload), repo, catalog)).rejects.toThrow("simulated write failure");
      expect(await repo.count()).toBe(0);
    } finally {
      spy.mockRestore();
      await store.close();
    }
  });

  it("exports and imports share_tokens separately with strict format checks", async () => {
    const store1 = new IndexedDBStore(new IDBFactory());
    const shareId = generateBase64Url128();
    const deleteToken = generateBase64Url256();
    await store1.putShareToken({
      share_id: shareId,
      delete_token: deleteToken,
      published_at: "2026-12-06T03:00:00.000Z",
    });

    const tokensJson = await exportShareTokensBackupJson(store1);
    expect(tokensJson).toContain(deleteToken);

    const store2 = new IndexedDBStore(new IDBFactory());
    const res = await importShareTokensBackupJson(tokensJson, store2);
    expect(res.importedCount).toBe(1);
    const list = await store2.listShareTokens();
    expect(list).toHaveLength(1);
    expect(list[0]!.delete_token).toBe(deleteToken);

    const same = await importShareTokensBackupJson(tokensJson, store2);
    expect(same).toEqual({ importedCount: 0, alreadyPresentCount: 1 });
    const conflicting = JSON.parse(tokensJson);
    const newShareId = generateBase64Url128();
    conflicting.share_tokens.unshift({ share_id: newShareId, delete_token: generateBase64Url256(), published_at: "2026-12-06T03:00:00Z" });
    conflicting.share_tokens[1].delete_token = generateBase64Url256();
    await expect(importShareTokensBackupJson(JSON.stringify(conflicting), store2)).rejects.toThrow("異なる秘密トークン");
    const afterConflict = await store2.listShareTokens();
    expect(afterConflict).toHaveLength(1);
    expect(afterConflict[0]!.delete_token).toBe(deleteToken);

    // Reject invalid token length
    await expect(
      importShareTokensBackupJson(
        JSON.stringify({
          format: "hoshimusubi-share-tokens-backup-v1",
          warning: "test",
          exported_at: "2026-12-06T03:00:00.000Z",
          share_tokens: [
            {
              share_id: shareId,
              delete_token: "too-short",
              published_at: "2026-12-06T03:00:00.000Z",
            },
          ],
        }),
        store2
      )
    ).rejects.toThrow();

    await store1.close();
    await store2.close();
  });
});
