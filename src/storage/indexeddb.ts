import type { RetryContext, StructuredGraphInput } from "../shared/generation-input";
import {
  MAX_LOCAL_CONSTELLATIONS,
  type AnchorData,
  type ConstellationRecord,
  type Edge,
  type StarID,
} from "../shared/types";
import { assignImportedIds, type ConstellationRepository, type ImportConstellationsResult } from "./constellation-repo";

export const IDB_NAME = "hoshimusubi_db";
export const IDB_VERSION = 2;

export const STORE_CONSTELLATIONS = "constellations";
export const STORE_DRAFTS = "drafts";
export const STORE_SHARE_TOKENS = "share_tokens";
export const STORE_PENDING_REQUESTS = "pending_requests";

export const GENERATION_ACTIVE_KEY = "generation:active";
export const DRAFT_EDITOR_KEY = "current_editor";
export const DRAFT_ACTIVE_JOB_KEY = "active_job";
export const DRAFT_CLIENT_META_KEY = "client_meta";

export interface EditorDraftRecord {
  key: typeof DRAFT_EDITOR_KEY;
  edges: Edge[];
  parent_share_id: string | null;
  updated_at: string;
}

export interface ClientMetaRecord {
  key: typeof DRAFT_CLIENT_META_KEY;
  client_id: string;
}

export interface ActiveJobDraftRecord {
  key: typeof DRAFT_ACTIVE_JOB_KEY;
  job_id: string;
  status: string;
  updated_at: string;
}

export interface ShareTokenRecord {
  share_id: string;
  delete_token: string;
  published_at: string;
}

export interface SharePendingRecord {
  key: `share:${string}`;
  local_id: string;
  share_id: string;
  delete_token: string;
  idempotency_key: string;
  client_id: string;
  constellation_snapshot: Record<string, unknown>;
  preview_png_base64: string;
  created_at_ms: number;
}

export interface GenerationPendingRecord {
  key: typeof GENERATION_ACTIVE_KEY;
  job_id: string;
  job_token: string;
  idempotency_key: string;
  client_id: string;
  local_id: string;
  stars: StarID[];
  edges: Edge[];
  anchor: AnchorData;
  image_png_base64: string;
  graph: StructuredGraphInput;
  retry_context: RetryContext | null;
  parent_share_id: string | null;
  created_at_ms: number;
  last_submit_ms: number | null;
  accepted_by_server: boolean;
  needs_enqueue_retry?: boolean;
  server_expires_at: number | null;
}

export class ActiveGenerationConflictError extends Error {
  constructor(message = "別の生成処理が進行中です") {
    super(message);
    this.name = "ActiveGenerationConflictError";
  }
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export class IndexedDBStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private persistRequested = false;

  constructor(private readonly factory: IDBFactory = globalThis.indexedDB) {}

  async open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        const req = this.factory.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_CONSTELLATIONS)) {
            const store = db.createObjectStore(STORE_CONSTELLATIONS, { keyPath: "id" });
            store.createIndex("created_at", "created_at", { unique: false });
          } else {
            const store = req.transaction?.objectStore(STORE_CONSTELLATIONS);
            if (store && !store.indexNames.contains("created_at")) {
              store.createIndex("created_at", "created_at", { unique: false });
            }
          }
          if (!db.objectStoreNames.contains(STORE_DRAFTS)) {
            db.createObjectStore(STORE_DRAFTS, { keyPath: "key" });
          }
          if (!db.objectStoreNames.contains(STORE_SHARE_TOKENS)) {
            db.createObjectStore(STORE_SHARE_TOKENS, { keyPath: "share_id" });
          }
          if (!db.objectStoreNames.contains(STORE_PENDING_REQUESTS)) {
            db.createObjectStore(STORE_PENDING_REQUESTS, { keyPath: "key" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Failed to open IndexedDB"));
      });
    }
    return this.dbPromise;
  }

  private async requestPersistOnce(): Promise<void> {
    if (this.persistRequested) return;
    this.persistRequested = true;
    try {
      await globalThis.navigator?.storage?.persist?.();
    } catch {
      // Ignore persist denial or unsupported browsers (spec 8.4)
    }
  }

  async close(): Promise<void> {
    if (this.dbPromise) {
      const db = await this.dbPromise;
      db.close();
      this.dbPromise = null;
    }
  }

  // --- Drafts ---
  async saveEditorDraft(edges: Edge[], parentShareId: string | null = null): Promise<void> {
    // Do not delay an earlier draft behind the browser's persistence prompt.
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(STORE_DRAFTS, "readwrite");
    const store = tx.objectStore(STORE_DRAFTS);
    const rec: EditorDraftRecord = {
      key: DRAFT_EDITOR_KEY,
      edges: edges.map((e) => [e[0], e[1]]),
      parent_share_id: parentShareId,
      updated_at: new Date().toISOString(),
    };
    store.put(rec);
    await txDone(tx);
  }

  async loadEditorDraft(): Promise<EditorDraftRecord | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_DRAFTS, "readonly");
    const res = await reqToPromise(tx.objectStore(STORE_DRAFTS).get(DRAFT_EDITOR_KEY));
    await txDone(tx);
    return (res as EditorDraftRecord | undefined) ?? null;
  }

  async clearEditorDraft(): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_DRAFTS, "readwrite");
    tx.objectStore(STORE_DRAFTS).delete(DRAFT_EDITOR_KEY);
    await txDone(tx);
  }

  async getOrCreateClientId(generator: () => string): Promise<string> {
    const db = await this.open();
    const readTx = db.transaction(STORE_DRAFTS, "readonly");
    const existing = (await reqToPromise(
      readTx.objectStore(STORE_DRAFTS).get(DRAFT_CLIENT_META_KEY)
    )) as ClientMetaRecord | undefined;
    await txDone(readTx);
    if (existing?.client_id) return existing.client_id;

    const newId = generator();
    const writeTx = db.transaction(STORE_DRAFTS, "readwrite");
    try {
      await reqToPromise(
        writeTx.objectStore(STORE_DRAFTS).add({
          key: DRAFT_CLIENT_META_KEY,
          client_id: newId,
        } satisfies ClientMetaRecord)
      );
      await txDone(writeTx);
      return newId;
    } catch {
      const retryTx = db.transaction(STORE_DRAFTS, "readonly");
      const raced = (await reqToPromise(
        retryTx.objectStore(STORE_DRAFTS).get(DRAFT_CLIENT_META_KEY)
      )) as ClientMetaRecord | undefined;
      await txDone(retryTx);
      return raced?.client_id ?? newId;
    }
  }

  // --- Atomic Generation Pending Lock (spec 8.4, 13.2) ---
  async acquireGenerationPending(record: GenerationPendingRecord): Promise<void> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction([STORE_PENDING_REQUESTS, STORE_DRAFTS], "readwrite");
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const draftsStore = tx.objectStore(STORE_DRAFTS);

    const addReq = pendingStore.add(record);
    try {
      await reqToPromise(addReq);
    } catch (err) {
      try {
        tx.abort();
      } catch {
        // ignore
      }
      if (err instanceof DOMException && err.name === "ConstraintError") {
        throw new ActiveGenerationConflictError();
      }
      throw err;
    }

    draftsStore.put({
      key: DRAFT_ACTIVE_JOB_KEY,
      job_id: record.job_id,
      status: "SUBMITTING",
      updated_at: new Date().toISOString(),
    } satisfies ActiveJobDraftRecord);
    await txDone(tx);
  }

  async getGenerationPending(): Promise<GenerationPendingRecord | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_PENDING_REQUESTS, "readonly");
    const res = await reqToPromise(
      tx.objectStore(STORE_PENDING_REQUESTS).get(GENERATION_ACTIVE_KEY)
    );
    await txDone(tx);
    return (res as GenerationPendingRecord | undefined) ?? null;
  }

  async updateGenerationPending(
    record: GenerationPendingRecord,
    activeJobStatus: string
  ): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction([STORE_PENDING_REQUESTS, STORE_DRAFTS], "readwrite");
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const current = await reqToPromise(pendingStore.get(GENERATION_ACTIVE_KEY)) as GenerationPendingRecord | undefined;
    if (current?.job_id !== record.job_id) {
      await txDone(tx);
      return false;
    }
    pendingStore.put(record);
    tx.objectStore(STORE_DRAFTS).put({
      key: DRAFT_ACTIVE_JOB_KEY,
      job_id: record.job_id,
      status: activeJobStatus,
      updated_at: new Date().toISOString(),
    } satisfies ActiveJobDraftRecord);
    await txDone(tx);
    return true;
  }

  async clearGenerationPending(jobId: string): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction([STORE_PENDING_REQUESTS, STORE_DRAFTS], "readwrite");
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const current = await reqToPromise(pendingStore.get(GENERATION_ACTIVE_KEY)) as GenerationPendingRecord | undefined;
    if (current?.job_id !== jobId) {
      await txDone(tx);
      return false;
    }
    pendingStore.delete(GENERATION_ACTIVE_KEY);
    tx.objectStore(STORE_DRAFTS).delete(DRAFT_ACTIVE_JOB_KEY);
    await txDone(tx);
    return true;
  }

  /**
   * Atomically save generated constellation, clear editor draft, clear active_job, and release generation lock (spec 13.2).
   */
  async commitGeneratedConstellation(record: ConstellationRecord, jobId: string): Promise<boolean> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(
      [STORE_CONSTELLATIONS, STORE_DRAFTS, STORE_PENDING_REQUESTS],
      "readwrite"
    );
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const current = await reqToPromise(pendingStore.get(GENERATION_ACTIVE_KEY)) as GenerationPendingRecord | undefined;
    if (current?.job_id !== jobId) {
      await txDone(tx);
      return false;
    }
    const constStore = tx.objectStore(STORE_CONSTELLATIONS);
    const existing = await reqToPromise(constStore.get(record.id));
    if (!existing) {
      const count = await reqToPromise(constStore.count());
      if (count >= MAX_LOCAL_CONSTELLATIONS) {
        tx.abort();
        throw new Error(`ローカル保存上限（${MAX_LOCAL_CONSTELLATIONS}星座）に達しています`);
      }
    }
    constStore.put(record);
    tx.objectStore(STORE_DRAFTS).delete(DRAFT_EDITOR_KEY);
    tx.objectStore(STORE_DRAFTS).delete(DRAFT_ACTIVE_JOB_KEY);
    pendingStore.delete(GENERATION_ACTIVE_KEY);
    await txDone(tx);
    return true;
  }

  // --- Share Tokens (spec 8.4, 12.1) ---
  async listShareTokens(): Promise<ShareTokenRecord[]> {
    const db = await this.open();
    const tx = db.transaction(STORE_SHARE_TOKENS, "readonly");
    const all = (await reqToPromise(
      tx.objectStore(STORE_SHARE_TOKENS).getAll()
    )) as ShareTokenRecord[];
    await txDone(tx);
    return all.sort((a, b) =>
      a.published_at > b.published_at ? -1 : a.published_at < b.published_at ? 1 : 0
    );
  }

  async putShareToken(record: ShareTokenRecord): Promise<void> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(STORE_SHARE_TOKENS, "readwrite");
    tx.objectStore(STORE_SHARE_TOKENS).put(record);
    await txDone(tx);
  }

  async importShareTokens(records: readonly ShareTokenRecord[]): Promise<{ importedCount: number; alreadyPresentCount: number }> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(STORE_SHARE_TOKENS, "readwrite");
    const store = tx.objectStore(STORE_SHARE_TOKENS);
    const all = await reqToPromise(store.getAll()) as ShareTokenRecord[];
    const existing = new Map(all.map((r) => [r.share_id, r]));
    const additions: ShareTokenRecord[] = [];
    let alreadyPresentCount = 0;
    for (const record of records) {
      const prior = existing.get(record.share_id);
      if (prior) {
        if (prior.delete_token !== record.delete_token) {
          await txDone(tx);
          throw new Error("同じ共有IDに異なる秘密トークンがあるため、インポートを中止しました");
        }
        alreadyPresentCount++;
      } else {
        existing.set(record.share_id, record);
        additions.push(record);
      }
    }
    for (const record of additions) store.add(record);
    await txDone(tx);
    return { importedCount: additions.length, alreadyPresentCount };
  }

  async deleteShareToken(shareId: string): Promise<void> {
    const db = await this.open();
    const tx = db.transaction(STORE_SHARE_TOKENS, "readwrite");
    tx.objectStore(STORE_SHARE_TOKENS).delete(shareId);
    await txDone(tx);
  }

  // --- Share Pending Requests (spec 8.4, 10.2) ---
  async getSharePending(localId: string): Promise<SharePendingRecord | null> {
    const db = await this.open();
    const tx = db.transaction(STORE_PENDING_REQUESTS, "readonly");
    const rec = await reqToPromise(tx.objectStore(STORE_PENDING_REQUESTS).get(`share:${localId}`));
    await txDone(tx);
    return (rec as SharePendingRecord | undefined) ?? null;
  }

  async saveSharePending(record: SharePendingRecord): Promise<void> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(STORE_PENDING_REQUESTS, "readwrite");
    // `add` is an atomic claim across tabs; never replace another request's secret.
    tx.objectStore(STORE_PENDING_REQUESTS).add(record);
    await txDone(tx);
  }

  async archiveSharePending(localId: string, shareId: string): Promise<boolean> {
    const db = await this.open();
    const tx = db.transaction([STORE_PENDING_REQUESTS, STORE_SHARE_TOKENS], "readwrite");
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const pending = await reqToPromise(pendingStore.get(`share:${localId}`)) as SharePendingRecord | undefined;
    if (!pending || pending.share_id !== shareId) {
      await txDone(tx);
      return false;
    }
    const tokenStore = tx.objectStore(STORE_SHARE_TOKENS);
    const existing = await reqToPromise(tokenStore.get(shareId)) as ShareTokenRecord | undefined;
    if (existing && existing.delete_token !== pending.delete_token) {
      await txDone(tx);
      throw new Error("既存の削除トークンと一致しないため、公開要求を保管できません");
    }
    if (!existing) tokenStore.add({ share_id: shareId, delete_token: pending.delete_token, published_at: new Date(pending.created_at_ms).toISOString() });
    pendingStore.delete(`share:${localId}`);
    await txDone(tx);
    return true;
  }

  async commitPublishedShare(
    updatedRecord: ConstellationRecord,
    tokenRecord: ShareTokenRecord
  ): Promise<boolean> {
    void this.requestPersistOnce();
    const db = await this.open();
    const tx = db.transaction(
      [STORE_CONSTELLATIONS, STORE_SHARE_TOKENS, STORE_PENDING_REQUESTS],
      "readwrite"
    );
    const tokenStore = tx.objectStore(STORE_SHARE_TOKENS);
    const existingToken = await reqToPromise(tokenStore.get(tokenRecord.share_id)) as ShareTokenRecord | undefined;
    if (existingToken && existingToken.delete_token !== tokenRecord.delete_token) {
      await txDone(tx);
      throw new Error("既存の削除トークンと一致しません");
    }
    const pendingStore = tx.objectStore(STORE_PENDING_REQUESTS);
    const pending = await reqToPromise(pendingStore.get(`share:${updatedRecord.id}`)) as SharePendingRecord | undefined;
    const recordStore = tx.objectStore(STORE_CONSTELLATIONS);
    const current = await reqToPromise(recordStore.get(updatedRecord.id)) as ConstellationRecord | undefined;
    if (!existingToken) tokenStore.add(tokenRecord);
    const isCurrent = pending?.share_id === tokenRecord.share_id;
    if (isCurrent) {
      if (current) recordStore.put({ ...current, share_state: "PUBLISHED", share_id: tokenRecord.share_id });
      pendingStore.delete(`share:${updatedRecord.id}`);
    }
    await txDone(tx);
    return isCurrent && !!current;
  }
}

export class IndexedDBConstellationRepository implements ConstellationRepository {
  constructor(private readonly store: IndexedDBStore) {}

  async list(): Promise<ConstellationRecord[]> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readonly");
    const all = (await reqToPromise(
      tx.objectStore(STORE_CONSTELLATIONS).getAll()
    )) as ConstellationRecord[];
    await txDone(tx);
    return all.sort((a, b) => {
      if (a.created_at !== b.created_at) {
        return a.created_at > b.created_at ? -1 : 1;
      }
      return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
    });
  }

  async get(id: string): Promise<ConstellationRecord | null> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readonly");
    const rec = await reqToPromise(tx.objectStore(STORE_CONSTELLATIONS).get(id));
    await txDone(tx);
    return (rec as ConstellationRecord | undefined) ?? null;
  }

  async save(record: ConstellationRecord): Promise<void> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readwrite");
    const store = tx.objectStore(STORE_CONSTELLATIONS);
    const existing = await reqToPromise(store.get(record.id));
    if (!existing) {
      const cnt = await reqToPromise(store.count());
      if (cnt >= MAX_LOCAL_CONSTELLATIONS) {
        tx.abort();
        throw new Error(`ローカル保存上限（${MAX_LOCAL_CONSTELLATIONS}星座）に達しています`);
      }
    }
    store.put(record);
    await txDone(tx);
  }

  async update(record: ConstellationRecord): Promise<void> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readwrite");
    const store = tx.objectStore(STORE_CONSTELLATIONS);
    const existing = await reqToPromise(store.get(record.id));
    if (!existing) {
      tx.abort();
      throw new Error(`Constellation not found: ${record.id}`);
    }
    store.put(record);
    await txDone(tx);
  }

  async delete(id: string): Promise<void> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readwrite");
    tx.objectStore(STORE_CONSTELLATIONS).delete(id);
    await txDone(tx);
  }

  async count(): Promise<number> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readonly");
    const cnt = await reqToPromise(tx.objectStore(STORE_CONSTELLATIONS).count());
    await txDone(tx);
    return cnt;
  }

  async importMany(records: readonly ConstellationRecord[]): Promise<ImportConstellationsResult> {
    const db = await this.store.open();
    const tx = db.transaction(STORE_CONSTELLATIONS, "readwrite");
    const store = tx.objectStore(STORE_CONSTELLATIONS);
    const keys = await reqToPromise(store.getAllKeys());
    if (keys.length + records.length > MAX_LOCAL_CONSTELLATIONS) {
      await txDone(tx);
      throw new Error(`保存上限（${MAX_LOCAL_CONSTELLATIONS}件）を超えるためインポートできません`);
    }
    let assigned: ReturnType<typeof assignImportedIds>;
    try {
      assigned = assignImportedIds(records, keys.map(String));
      for (const record of assigned.records) store.add(record);
    } catch (err) {
      tx.abort();
      throw err;
    }
    await txDone(tx);
    return { importedCount: assigned.records.length, reassignedIdCount: assigned.reassignedIdCount };
  }
}
