import { parseJsonStrict } from "../shared/canonical-json";
import { isValidStarId, normalizeGraph } from "../shared/graph";
import { isValidBase64Url128, isValidBase64Url256 } from "../shared/ids";
import {
  MAX_EDGES,
  MAX_LOCAL_CONSTELLATIONS,
  SCHEMA_VERSION,
  type ConstellationRecord,
  type Edge,
  type ShareState,
} from "../shared/types";
import {
  isValidMotif,
  isValidName,
  validateAnchorData,
  validateIllustration,
} from "../shared/vector-validator";
import type { ConstellationRepository, ImportConstellationsResult } from "./constellation-repo";
import type { IndexedDBStore, ShareTokenRecord } from "./indexeddb";

export const CONSTELLATIONS_BACKUP_FORMAT = "hoshimusubi-constellations-backup-v2";
export const SHARE_TOKENS_BACKUP_FORMAT = "hoshimusubi-share-tokens-backup-v1";
export const MAX_BACKUP_JSON_BYTES = 64 * 1024 * 1024;
export const MAX_TOKEN_BACKUP_JSON_BYTES = 1024 * 1024;
const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const SHARE_STATES: ReadonlySet<ShareState> = new Set([
  "PRIVATE",
  "PUBLISHING",
  "PUBLISHED",
  "SHARE_ERROR",
  "REVOKED",
]);

const CONSTELLATION_KEYS: ReadonlyArray<keyof ConstellationRecord> = [
  "id",
  "name",
  "motif",
  "type",
  "stars",
  "edges",
  "illustration",
  "anchor",
  "visible",
  "created_at",
  "parent_share_id",
  "source_share_id",
  "share_state",
  "share_id",
  "catalog_version",
  "schema_version",
];

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function hasOnlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) return false;
  }
  return true;
}

export interface ConstellationsBackupPayload {
  format: typeof CONSTELLATIONS_BACKUP_FORMAT;
  schema_version: 2;
  exported_at: string;
  constellations: ConstellationRecord[];
}

export interface ShareTokensBackupPayload {
  format: typeof SHARE_TOKENS_BACKUP_FORMAT;
  warning: string;
  exported_at: string;
  share_tokens: ShareTokenRecord[];
}

export async function exportConstellationsBackupJson(
  repo: ConstellationRepository
): Promise<string> {
  const list = await repo.list();
  const sanitized: ConstellationRecord[] = list.map((r) => ({
    id: r.id,
    name: r.name,
    motif: r.motif,
    type: r.type,
    stars: [...r.stars],
    edges: r.edges.map((e) => [e[0], e[1]]),
    illustration: structuredClone(r.illustration),
    anchor: structuredClone(r.anchor),
    visible: r.visible,
    created_at: r.created_at,
    parent_share_id: r.parent_share_id,
    source_share_id: r.source_share_id,
    share_state: r.share_state,
    share_id: r.share_id,
    catalog_version: r.catalog_version,
    schema_version: r.schema_version,
  }));

  const payload: ConstellationsBackupPayload = {
    format: CONSTELLATIONS_BACKUP_FORMAT,
    schema_version: SCHEMA_VERSION,
    exported_at: new Date().toISOString(),
    constellations: sanitized,
  };
  const json = JSON.stringify(payload);
  if (new TextEncoder().encode(json).byteLength > MAX_BACKUP_JSON_BYTES) {
    throw new Error("バックアップが上限（64 MiB）を超えるため書き出せません");
  }
  return json;
}

export interface AvailableCatalog {
  version: string;
  starIds: ReadonlySet<string>;
}

export async function importConstellationsBackupJson(
  rawJson: string,
  repo: ConstellationRepository,
  catalog: AvailableCatalog
): Promise<ImportConstellationsResult> {
  const byteLen = new TextEncoder().encode(rawJson).byteLength;
  if (byteLen > MAX_BACKUP_JSON_BYTES) {
    throw new Error("バックアップファイルが上限（64 MiB）を超えています");
  }

  const parsedRes = parseJsonStrict(rawJson);
  if (!parsedRes.ok || !isPlainObject(parsedRes.value)) {
    throw new Error(`JSONの解析に失敗しました: ${parsedRes.error ?? "不正な形式"}`);
  }
  const root = parsedRes.value;
  if (!hasOnlyKeys(root, ["format", "schema_version", "exported_at", "constellations"])) {
    throw new Error("バックアップファイルに未知のキーが含まれています");
  }
  if (root.format !== CONSTELLATIONS_BACKUP_FORMAT || root.schema_version !== SCHEMA_VERSION) {
    throw new Error("未対応の星座バックアップ形式またはバージョンです");
  }
  if (typeof root.exported_at !== "string" || Number.isNaN(Date.parse(root.exported_at))) {
    throw new Error("exported_at が不正です");
  }
  if (!Array.isArray(root.constellations)) {
    throw new Error("constellations が配列ではありません");
  }
  if (root.constellations.length > MAX_LOCAL_CONSTELLATIONS) {
    throw new Error(`インポート件数が上限（${MAX_LOCAL_CONSTELLATIONS}件）を超えています`);
  }

  const validated: ConstellationRecord[] = [];
  for (let i = 0; i < root.constellations.length; i++) {
    const item = root.constellations[i];
    if (!isPlainObject(item) || !hasOnlyKeys(item, CONSTELLATION_KEYS)) {
      throw new Error(`constellations[${i}] に未知キーまたは不正形式が含まれています`);
    }
    if (typeof item.id !== "string" || !ULID_RE.test(item.id)) {
      throw new Error(`constellations[${i}].id が不正です`);
    }
    if (!isValidName(item.name) || !isValidMotif(item.motif)) {
      throw new Error(`constellations[${i}] の星座名またはモチーフが不正です`);
    }
    if (item.type !== "existing" && item.type !== "generated" && item.type !== "canis_minor") {
      throw new Error(`constellations[${i}].type が不正です`);
    }
    if (!Array.isArray(item.edges) || item.edges.length < 1 || item.edges.length > MAX_EDGES) {
      throw new Error(`constellations[${i}].edges の件数が不正です`);
    }

    const rawEdges: Edge[] = [];
    for (let eIdx = 0; eIdx < item.edges.length; eIdx++) {
      const e = item.edges[eIdx];
      if (!Array.isArray(e) || e.length !== 2 || !isValidStarId(e[0]) || !isValidStarId(e[1])) {
        throw new Error(`constellations[${i}].edges[${eIdx}] が不正です`);
      }
      if (e[0] === e[1]) {
        throw new Error(`constellations[${i}].edges[${eIdx}] に自己ループが含まれています`);
      }
      if (!catalog.starIds.has(e[0]) || !catalog.starIds.has(e[1])) {
        throw new Error(`constellations[${i}] に現在のカタログに存在しない恒星があります`);
      }
      rawEdges.push([e[0], e[1]]);
    }

    const norm = normalizeGraph(rawEdges);
    if (norm.edges.length !== item.edges.length) {
      throw new Error(`constellations[${i}].edges に重複が含まれています`);
    }

    if (!Array.isArray(item.stars) || item.stars.length !== norm.stars.length) {
      throw new Error(`constellations[${i}].stars がエッジ端点集合と一致しません`);
    }
    const sortedInputStars = [...item.stars].map((s) => String(s)).sort();
    for (let sIdx = 0; sIdx < norm.stars.length; sIdx++) {
      if (sortedInputStars[sIdx] !== norm.stars[sIdx]) {
        throw new Error(`constellations[${i}].stars がエッジ端点集合と一致しません`);
      }
    }

    const illusCheck = validateIllustration(item.illustration);
    if (!illusCheck.ok || !illusCheck.value) {
      throw new Error(`constellations[${i}].illustration が不正です: ${illusCheck.error}`);
    }
    const anchorCheck = validateAnchorData(item.anchor);
    if (!anchorCheck.ok || !anchorCheck.value) {
      throw new Error(`constellations[${i}].anchor が不正です: ${anchorCheck.error}`);
    }

    if (typeof item.visible !== "boolean") {
      throw new Error(`constellations[${i}].visible が不正です`);
    }
    if (typeof item.created_at !== "string" || Number.isNaN(Date.parse(item.created_at))) {
      throw new Error(`constellations[${i}].created_at が不正です`);
    }
    if (item.parent_share_id !== null && !isValidBase64Url128(item.parent_share_id)) {
      throw new Error(`constellations[${i}].parent_share_id が不正です`);
    }
    if (item.source_share_id !== null && !isValidBase64Url128(item.source_share_id)) {
      throw new Error(`constellations[${i}].source_share_id が不正です`);
    }
    if (typeof item.share_state !== "string" || !SHARE_STATES.has(item.share_state as ShareState)) {
      throw new Error(`constellations[${i}].share_state が不正です`);
    }
    if (item.share_id !== null && !isValidBase64Url128(item.share_id)) {
      throw new Error(`constellations[${i}].share_id が不正です`);
    }
    if (
      item.catalog_version !== catalog.version
    ) {
      throw new Error(`constellations[${i}] は未対応のカタログバージョンです`);
    }
    if (item.schema_version !== SCHEMA_VERSION) {
      throw new Error(`constellations[${i}].schema_version が不正です`);
    }

    validated.push({
      id: item.id,
      name: item.name,
      motif: item.motif,
      type: item.type,
      stars: norm.stars,
      edges: norm.edges,
      illustration: illusCheck.value,
      anchor: anchorCheck.value,
      visible: item.visible,
      created_at: item.created_at,
      parent_share_id: item.parent_share_id,
      source_share_id: item.source_share_id,
      share_state: item.share_state as ShareState,
      share_id: item.share_id,
      catalog_version: item.catalog_version,
      schema_version: SCHEMA_VERSION,
    });
  }

  return repo.importMany(validated);
}

export async function exportShareTokensBackupJson(store: IndexedDBStore): Promise<string> {
  const tokens = await store.listShareTokens();
  if (tokens.length > MAX_LOCAL_CONSTELLATIONS) {
    throw new Error(`秘密トークンが上限（${MAX_LOCAL_CONSTELLATIONS}件）を超えるため書き出せません`);
  }
  const payload: ShareTokensBackupPayload = {
    format: SHARE_TOKENS_BACKUP_FORMAT,
    warning:
      "このファイルには共有URLの削除用秘密トークンが含まれます。第三者に共有・公開しないでください。",
    exported_at: new Date().toISOString(),
    share_tokens: tokens.map((t) => ({
      share_id: t.share_id,
      delete_token: t.delete_token,
      published_at: t.published_at,
    })),
  };
  const json = JSON.stringify(payload, null, 2);
  if (new TextEncoder().encode(json).byteLength > MAX_TOKEN_BACKUP_JSON_BYTES) {
    throw new Error("トークンバックアップが上限（1 MiB）を超えるため書き出せません");
  }
  return json;
}

export async function importShareTokensBackupJson(
  rawJson: string,
  store: IndexedDBStore
): Promise<{ importedCount: number; alreadyPresentCount: number }> {
  const byteLen = new TextEncoder().encode(rawJson).byteLength;
  if (byteLen > MAX_TOKEN_BACKUP_JSON_BYTES) {
    throw new Error("トークンバックアップファイルが上限（1 MiB）を超えています");
  }
  const parsedRes = parseJsonStrict(rawJson);
  if (!parsedRes.ok || !isPlainObject(parsedRes.value)) {
    throw new Error(`JSONの解析に失敗しました: ${parsedRes.error ?? "不正な形式"}`);
  }
  const root = parsedRes.value;
  if (!hasOnlyKeys(root, ["format", "warning", "exported_at", "share_tokens"])) {
    throw new Error("トークンバックアップに未知のキーが含まれています");
  }
  if (root.format !== SHARE_TOKENS_BACKUP_FORMAT) {
    throw new Error("未対応のトークンバックアップ形式です");
  }
  if (typeof root.exported_at !== "string" || Number.isNaN(Date.parse(root.exported_at))) {
    throw new Error("exported_at が不正です");
  }
  if (!Array.isArray(root.share_tokens) || root.share_tokens.length > MAX_LOCAL_CONSTELLATIONS) {
    throw new Error("share_tokens の形式または件数が不正です");
  }

  const validated: ShareTokenRecord[] = [];
  for (let i = 0; i < root.share_tokens.length; i++) {
    const t = root.share_tokens[i];
    if (!isPlainObject(t) || !hasOnlyKeys(t, ["share_id", "delete_token", "published_at"])) {
      throw new Error(`share_tokens[${i}] の形式が不正です`);
    }
    if (!isValidBase64Url128(t.share_id)) {
      throw new Error(`share_tokens[${i}].share_id が不正です`);
    }
    if (!isValidBase64Url256(t.delete_token)) {
      throw new Error(`share_tokens[${i}].delete_token が不正です`);
    }
    if (typeof t.published_at !== "string" || Number.isNaN(Date.parse(t.published_at))) {
      throw new Error(`share_tokens[${i}].published_at が不正です`);
    }
    validated.push({
      share_id: t.share_id,
      delete_token: t.delete_token,
      published_at: t.published_at,
    });
  }

  return store.importShareTokens(validated);
}
