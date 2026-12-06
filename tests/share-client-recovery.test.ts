import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateBase64Url128, generateBase64Url256 } from "../src/shared/ids";
import { CANIS_MINOR_ILLUSTRATION, CATALOG_VERSION, SCHEMA_VERSION, type ConstellationRecord } from "../src/shared/types";
import { IndexedDBConstellationRepository, IndexedDBStore, type SharePendingRecord } from "../src/storage/indexeddb";

vi.mock("../src/export/star-chart-renderer", () => ({
  renderOgpPngForConstellation: vi.fn(async () => ({ ok: true, bytes: new Uint8Array([1, 2, 3]) })),
}));
vi.mock("../src/ui/turnstile", () => ({ acquireTurnstileToken: vi.fn(async () => "test-token") }));

import { publishConstellationShare, revokeSharedConstellation } from "../src/editor/share-client";

function sampleRecord(): ConstellationRecord {
  return {
    id: "01JEB8X9K2M4N6P8Q0R2S4T6V8", name: "こいぬ座", motif: "小さな犬", type: "canis_minor",
    stars: ["hip:1", "hip:2"], edges: [["hip:1", "hip:2"]], illustration: CANIS_MINOR_ILLUSTRATION,
    anchor: { projection: "canis_arc", center: [1, 0, 0], basis_u: [0, 1, 0], basis_v: [0, 0, 1], bounds: { cx: 0, cy: 0, size: 0.5 }, scale: 1, rotation: 0 },
    visible: true, created_at: "2026-12-06T03:00:00Z", parent_share_id: null, source_share_id: null,
    share_state: "PRIVATE", share_id: null, catalog_version: CATALOG_VERSION, schema_version: SCHEMA_VERSION,
  };
}

function pendingFor(record: ConstellationRecord, ageMs = 0): SharePendingRecord {
  return {
    key: `share:${record.id}`, local_id: record.id, share_id: generateBase64Url128(),
    delete_token: generateBase64Url256(), idempotency_key: generateBase64Url128(), client_id: generateBase64Url128(),
    constellation_snapshot: {
      name: record.name, motif: record.motif, type: record.type, stars: record.stars, edges: record.edges,
      illustration: record.illustration, anchor: record.anchor, parent_share_id: record.parent_share_id,
      catalog_version: record.catalog_version, schema_version: record.schema_version,
    },
    preview_png_base64: "AQID", created_at_ms: Date.now() - ageMs,
  };
}

describe("share recovery and cross-tab safety", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

  it("atomically claims the pending slot and preserves both secrets across stale completion", async () => {
    const factory = new IDBFactory();
    const a = new IndexedDBStore(factory), b = new IndexedDBStore(factory);
    const repo = new IndexedDBConstellationRepository(a);
    const rec = sampleRecord();
    await repo.save(rec);
    const first = pendingFor(rec), second = pendingFor(rec);
    const claims = await Promise.allSettled([a.saveSharePending(first), b.saveSharePending(second)]);
    expect(claims.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = (await a.getSharePending(rec.id))!;
    const loser = winner.share_id === first.share_id ? second : first;
    expect(await a.archiveSharePending(rec.id, winner.share_id)).toBe(true);
    await b.saveSharePending(loser);
    expect(await a.commitPublishedShare(rec, { share_id: winner.share_id, delete_token: winner.delete_token, published_at: new Date().toISOString() })).toBe(false);
    expect((await a.getSharePending(rec.id))?.share_id).toBe(loser.share_id);
    expect((await a.listShareTokens()).find((t) => t.share_id === winner.share_id)?.delete_token).toBe(winner.delete_token);
    expect((await repo.get(rec.id))?.share_state).toBe("PRIVATE");
    await a.close(); await b.close();
  });

  it("keeps an expired pending secret and archives it without resending", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const rec = sampleRecord();
    await repo.save(rec);
    const pending = pendingFor(rec, 24 * 60 * 60 * 1000 + 1);
    await store.saveSharePending(pending);
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    await expect(publishConstellationShare({ record: rec, stars: [], starVecMap: new Map(), origin: "https://example.test", store, repo, expectedPendingShareId: pending.share_id })).rejects.toThrow("再送期限");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await store.getSharePending(rec.id))?.delete_token).toBe(pending.delete_token);
    expect(await store.archiveSharePending(rec.id, pending.share_id)).toBe(true);
    expect((await store.listShareTokens())[0]?.delete_token).toBe(pending.delete_token);
    await store.close();
  });

  it("does not publish another tab's pending snapshot without showing it", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const rec = sampleRecord();
    await repo.save(rec);
    const pending = pendingFor(rec);
    await store.saveSharePending(pending);
    const fetchMock = vi.fn(); vi.stubGlobal("fetch", fetchMock);
    await expect(publishConstellationShare({ record: rec, stars: [], starVecMap: new Map(), origin: "https://example.test", store, repo, expectedPendingShareId: null })).rejects.toThrow("公開状況が変わりました");
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await store.getSharePending(rec.id))?.share_id).toBe(pending.share_id);
    await store.close();
  });

  it("archives the secret after a definitive rejection instead of dropping it", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const rec = sampleRecord();
    await repo.save(rec);
    const pending = pendingFor(rec);
    await store.saveSharePending(pending);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "INVALID_INPUT", message: "rejected" } }, { status: 400 })));
    await expect(publishConstellationShare({ record: rec, stars: [], starVecMap: new Map(), origin: "https://example.test", store, repo, expectedPendingShareId: pending.share_id })).rejects.toThrow("rejected");
    expect(await store.getSharePending(rec.id)).toBeNull();
    expect((await store.listShareTokens())[0]?.delete_token).toBe(pending.delete_token);
    await store.close();
  });

  it("retries the displayed pending snapshot without overwriting later local edits", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const original = sampleRecord();
    const edited = { ...original, anchor: { ...original.anchor, scale: 2 } };
    await repo.save(edited);
    const pending = pendingFor(original);
    await store.saveSharePending(pending);
    let posted: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      posted = JSON.parse(String(init.body));
      return Response.json({ share_id: pending.share_id, share_url: `https://example.test/s/${pending.share_id}`, expires_in_days: 180 }, { status: 201 });
    }));
    const result = await publishConstellationShare({ record: edited, stars: [], starVecMap: new Map(), origin: "https://example.test", store, repo, expectedPendingShareId: pending.share_id });
    expect((posted?.constellation as { anchor: { scale: number } }).anchor.scale).toBe(1);
    expect(result.record.anchor.scale).toBe(2);
    expect(result.record.share_id).toBe(pending.share_id);
    expect((await store.listShareTokens())[0]?.delete_token).toBe(pending.delete_token);
    await store.close();
  });

  it("never drops a retained secret after a 404 while revocation is uncertain", async () => {
    const store = new IndexedDBStore(new IDBFactory());
    const repo = new IndexedDBConstellationRepository(store);
    const pending = pendingFor(sampleRecord());
    await store.putShareToken({ share_id: pending.share_id, delete_token: pending.delete_token, published_at: new Date().toISOString() });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 404 })));
    await expect(revokeSharedConstellation({ shareId: pending.share_id, deleteToken: pending.delete_token, store, repo })).rejects.toThrow("見つかりません");
    expect((await store.listShareTokens())[0]?.delete_token).toBe(pending.delete_token);
    await store.close();
  });
});
