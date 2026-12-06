import {
  MAX_LOCAL_CONSTELLATIONS,
  type ConstellationRecord,
} from "../shared/types";
import { generateUlid } from "../shared/graph";

export interface ImportConstellationsResult {
  importedCount: number;
  reassignedIdCount: number;
}

export function assignImportedIds(
  records: readonly ConstellationRecord[], existingIds: Iterable<string>
): { records: ConstellationRecord[]; reassignedIdCount: number } {
  const used = new Set(existingIds);
  let reassignedIdCount = 0;
  const assigned = records.map((record) => {
    const copy = structuredClone(record);
    if (used.has(copy.id)) {
      do { copy.id = generateUlid(); } while (used.has(copy.id));
      copy.share_state = "PRIVATE";
      copy.share_id = null;
      reassignedIdCount++;
    }
    used.add(copy.id);
    return copy;
  });
  return { records: assigned, reassignedIdCount };
}

export interface ConstellationRepository {
  list(): Promise<ConstellationRecord[]>;
  get(id: string): Promise<ConstellationRecord | null>;
  save(record: ConstellationRecord): Promise<void>;
  update(record: ConstellationRecord): Promise<void>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
  importMany(records: readonly ConstellationRecord[]): Promise<ImportConstellationsResult>;
}

/**
 * In-memory constellation store used in Phase 1-2.
 * Phase 4 will swap in the IndexedDB (`hoshimusubi_db` v2) implementation behind this interface.
 */
export class InMemoryConstellationRepository implements ConstellationRepository {
  private readonly records = new Map<string, ConstellationRecord>();

  async list(): Promise<ConstellationRecord[]> {
    return Array.from(this.records.values()).sort((a, b) => {
      if (a.created_at !== b.created_at) {
        return a.created_at > b.created_at ? -1 : 1;
      }
      return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
    });
  }

  async get(id: string): Promise<ConstellationRecord | null> {
    return this.records.get(id) ?? null;
  }

  async save(record: ConstellationRecord): Promise<void> {
    if (!this.records.has(record.id) && this.records.size >= MAX_LOCAL_CONSTELLATIONS) {
      throw new Error(`ローカル保存上限（${MAX_LOCAL_CONSTELLATIONS}星座）に達しています`);
    }
    this.records.set(record.id, structuredClone(record));
  }

  async update(record: ConstellationRecord): Promise<void> {
    if (!this.records.has(record.id)) {
      throw new Error(`Constellation not found: ${record.id}`);
    }
    this.records.set(record.id, structuredClone(record));
  }

  async delete(id: string): Promise<void> {
    this.records.delete(id);
  }

  async count(): Promise<number> {
    return this.records.size;
  }

  async importMany(records: readonly ConstellationRecord[]): Promise<ImportConstellationsResult> {
    if (this.records.size + records.length > MAX_LOCAL_CONSTELLATIONS) {
      throw new Error(`保存上限（${MAX_LOCAL_CONSTELLATIONS}件）を超えるためインポートできません`);
    }
    const assigned = assignImportedIds(records, this.records.keys());
    for (const record of assigned.records) this.records.set(record.id, record);
    return { importedCount: assigned.records.length, reassignedIdCount: assigned.reassignedIdCount };
  }
}
