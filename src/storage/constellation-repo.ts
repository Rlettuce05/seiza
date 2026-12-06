import {
  MAX_LOCAL_CONSTELLATIONS,
  type ConstellationRecord,
} from "../shared/types";

export interface ConstellationRepository {
  list(): Promise<ConstellationRecord[]>;
  get(id: string): Promise<ConstellationRecord | null>;
  save(record: ConstellationRecord): Promise<void>;
  update(record: ConstellationRecord): Promise<void>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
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
}
