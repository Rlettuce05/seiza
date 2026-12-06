import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  generateBase64Url128,
  generateBase64Url256,
  jobIdToLocalUlid,
} from "../src/shared/ids";
import {
  CANIS_MINOR_ILLUSTRATION,
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ConstellationRecord,
} from "../src/shared/types";
import {
  ActiveGenerationConflictError,
  GENERATION_ACTIVE_KEY,
  IDB_VERSION,
  IndexedDBConstellationRepository,
  IndexedDBStore,
  STORE_CONSTELLATIONS,
  STORE_DRAFTS,
  STORE_PENDING_REQUESTS,
  STORE_SHARE_TOKENS,
  type GenerationPendingRecord,
} from "../src/storage/indexeddb";

describe("IndexedDB 4-store persistence and atomic generation lock (LOCAL-01)", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the newest draft when the persistence permission prompt is pending", async () => {
    let resolvePersist!: (value: boolean) => void;
    const prompt = new Promise<boolean>((resolve) => { resolvePersist = resolve; });
    vi.stubGlobal("navigator", { storage: { persist: () => prompt } });
    const store = new IndexedDBStore(new IDBFactory());
    const first = store.saveEditorDraft([["hip:1", "hip:2"]]);
    const second = store.saveEditorDraft([["hip:1", "hip:2"], ["hip:2", "hip:3"]]);
    await Promise.all([first, second]);
    resolvePersist(false);
    expect((await store.loadEditorDraft())?.edges).toHaveLength(2);
    await store.close();
  });
  it("creates hoshimusubi_db v2 with all 4 stores and created_at index", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDBStore(factory);
    const db = await store.open();
    expect(db.version).toBe(IDB_VERSION);
    expect(Array.from(db.objectStoreNames).sort()).toEqual(
      [STORE_CONSTELLATIONS, STORE_DRAFTS, STORE_PENDING_REQUESTS, STORE_SHARE_TOKENS].sort()
    );
    await store.close();
  });

  it("enforces atomic generation:active lock across concurrent tabs and commits generation atomically", async () => {
    const factory = new IDBFactory();
    const store = new IndexedDBStore(factory);
    const repo = new IndexedDBConstellationRepository(store);

    // Save editor draft first
    await store.saveEditorDraft([
      ["hip:1", "hip:2"],
      ["hip:2", "hip:3"],
    ]);
    const loadedDraft = await store.loadEditorDraft();
    expect(loadedDraft?.edges).toHaveLength(2);

    const jobId = generateBase64Url128();
    const pending: GenerationPendingRecord = {
      key: GENERATION_ACTIVE_KEY,
      job_id: jobId,
      job_token: generateBase64Url256(),
      idempotency_key: generateBase64Url128(),
      client_id: generateBase64Url128(),
      local_id: jobIdToLocalUlid(jobId),
      stars: ["hip:1", "hip:2", "hip:3"],
      edges: [
        ["hip:1", "hip:2"],
        ["hip:2", "hip:3"],
      ],
      anchor: {
        projection: "aeqd",
        center: [1, 0, 0],
        basis_u: [0, 1, 0],
        basis_v: [0, 0, 1],
        bounds: { cx: 0, cy: 0, size: 0.4 },
        scale: 1,
        rotation: 0,
      },
      image_png_base64: "AA==",
      graph: {
        total_stars: 3,
        total_edges: 2,
        stars: [
          { id: "s001", x: 0.2, y: 0.4 },
          { id: "s002", x: 0.5, y: 0.7 },
          { id: "s003", x: 0.8, y: 0.3 },
        ],
        edges: [
          ["s001", "s002"],
          ["s002", "s003"],
        ],
      },
      retry_context: null,
      parent_share_id: null,
      created_at_ms: Date.now(),
      last_submit_ms: null,
      accepted_by_server: false,
      server_expires_at: null,
    };

    // First tab acquires lock; second tab must fail with ActiveGenerationConflictError
    await store.acquireGenerationPending(pending);
    await expect(store.acquireGenerationPending(pending)).rejects.toBeInstanceOf(
      ActiveGenerationConflictError
    );

    const record: ConstellationRecord = {
      id: pending.local_id,
      name: "夜風の帆船座",
      motif: "静かな夜の星海を渡る小さな帆船",
      type: "generated",
      stars: pending.stars,
      edges: pending.edges,
      illustration: CANIS_MINOR_ILLUSTRATION,
      anchor: pending.anchor,
      visible: true,
      created_at: new Date().toISOString(),
      parent_share_id: null,
      source_share_id: null,
      share_state: "PRIVATE",
      share_id: null,
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };

    // Atomic commit saves constellation, clears editor draft, and releases generation lock
    expect(await store.commitGeneratedConstellation(record, "different-job")).toBe(false);
    expect(await store.clearGenerationPending("different-job")).toBe(false);
    expect(await store.updateGenerationPending({ ...pending, job_id: "different-job" }, "QUEUED")).toBe(false);
    expect((await store.getGenerationPending())?.job_id).toBe(jobId);
    expect((await store.loadEditorDraft())?.edges).toHaveLength(2);
    expect(await store.commitGeneratedConstellation(record, jobId)).toBe(true);

    const list = await repo.list();
    expect(list).toHaveLength(1);
    expect(list[0]!.id).toBe(pending.local_id);
    expect(await store.loadEditorDraft()).toBeNull();
    expect(await store.getGenerationPending()).toBeNull();

    const newer = { ...pending, job_id: generateBase64Url128() };
    await store.acquireGenerationPending(newer);
    expect(await store.clearGenerationPending(jobId)).toBe(false);
    expect(await store.updateGenerationPending(pending, "QUEUED")).toBe(false);
    expect(await store.commitGeneratedConstellation(record, jobId)).toBe(false);
    expect((await store.getGenerationPending())?.job_id).toBe(newer.job_id);

    await store.close();
  });
});
