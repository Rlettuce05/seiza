import { IDBFactory } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GenerationClient } from "../src/editor/generation-client";
import { GENERATION_ACTIVE_KEY, IndexedDBStore, type GenerationPendingRecord } from "../src/storage/indexeddb";

function pendingJob(): GenerationPendingRecord {
  return {
    key: GENERATION_ACTIVE_KEY, job_id: "job-a", job_token: "job-secret",
    idempotency_key: "same-key", client_id: "client-a", local_id: "local-a",
    stars: ["hip:1", "hip:2", "hip:3"],
    edges: [["hip:1", "hip:2"], ["hip:2", "hip:3"]],
    anchor: { projection: "aeqd", center: [1, 0, 0], basis_u: [0, 1, 0], basis_v: [0, 0, 1], bounds: { cx: 0, cy: 0, size: 0.4 }, scale: 1, rotation: 0 },
    image_png_base64: "AA==",
    graph: { total_stars: 3, total_edges: 2, stars: [], edges: [] },
    retry_context: null, parent_share_id: null,
    created_at_ms: Date.now() - 10_000, last_submit_ms: Date.now() - 6000,
    accepted_by_server: true, needs_enqueue_retry: true, server_expires_at: null,
  };
}

describe("generation recovery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("retries the same request after an enqueue failure, including after restart", async () => {
    vi.stubGlobal("document", { hidden: false, addEventListener: () => {} });
    vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => {} });
    const store = new IndexedDBStore(new IDBFactory());
    const pending = pendingJob();
    await store.acquireGenerationPending(pending);
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === "POST") {
        return Response.json({ job_id: pending.job_id, status: "QUEUED", expires_at: 9999999999 }, { status: 202 });
      }
      return Response.json({ job_id: pending.job_id, status: "QUEUED", expires_at: 9999999999 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = new GenerationClient(store, () => {}, async () => {});
    await client.resumeOnStartup();
    expect(client.getState().phase).toBe("RECHECK");
    await client.recheckPending();
    expect(fetchMock.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET"]);
    const [url, options] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/generations");
    expect((options.headers as Record<string, string>)["Idempotency-Key"]).toBe(pending.idempotency_key);
    expect(JSON.parse(options.body as string).job_id).toBe(pending.job_id);
    expect((await store.getGenerationPending())?.needs_enqueue_retry).toBe(false);
    await store.close();
  });

  it("does not discard a replacement job from a stale tab", async () => {
    vi.stubGlobal("document", { hidden: false, addEventListener: () => {} });
    vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => {} });
    const store = new IndexedDBStore(new IDBFactory());
    const pending = pendingJob();
    await store.acquireGenerationPending(pending);
    const client = new GenerationClient(store, () => {}, async () => {});
    await client.resumeOnStartup();
    await store.clearGenerationPending(pending.job_id);
    await store.acquireGenerationPending({ ...pending, job_id: "job-b" });
    await client.discardPending();
    expect((await store.getGenerationPending())?.job_id).toBe("job-b");
    await store.close();
  });

  it("does not resend a request after its five-minute lifetime", async () => {
    vi.stubGlobal("document", { hidden: false, addEventListener: () => {} });
    vi.stubGlobal("window", { setTimeout: () => 1, clearTimeout: () => {} });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const store = new IndexedDBStore(new IDBFactory());
    const pending = { ...pendingJob(), created_at_ms: Date.now() - 300_001 };
    await store.acquireGenerationPending(pending);
    const client = new GenerationClient(store, () => {}, async () => {});
    await client.resumeOnStartup();
    await client.recheckPending();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client.getState().phase).toBe("ERROR");
    expect(await store.getGenerationPending()).toBeNull();
    await store.close();
  });
});
