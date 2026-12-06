import { renderOgpPngForConstellation } from "../export/star-chart-renderer";
import { generateBase64Url128, generateBase64Url256 } from "../shared/ids";
import { bytesToBase64 } from "../shared/png-encoder";
import { canonicalizeJson } from "../shared/canonical-json";
import type {
  ApiError,
  ConstellationRecord,
  PublicConstellation,
  StarID,
  StarRecord,
  Vec3,
} from "../shared/types";
import type { ConstellationRepository } from "../storage/constellation-repo";
import type {
  IndexedDBStore,
  SharePendingRecord,
  ShareTokenRecord,
} from "../storage/indexeddb";
import { acquireTurnstileToken } from "../ui/turnstile";

export type ReportReason = "SPAM" | "INAPPROPRIATE" | "COPYRIGHT" | "OTHER";

export interface PublishShareResponse {
  share_id: string;
  share_url: string;
  expires_in_days: number;
}

export type FetchSharedResult =
  | { ok: true; data: PublicConstellation }
  | { ok: false; status: number; code: string; message: string };

const SHARE_PENDING_TTL_MS = 24 * 60 * 60 * 1000;

export function isSharePendingExpired(pending: SharePendingRecord, nowMs = Date.now()): boolean {
  return nowMs - pending.created_at_ms >= SHARE_PENDING_TTL_MS;
}

function toPublicSnapshot(rec: ConstellationRecord): Record<string, unknown> {
  return {
    name: rec.name,
    motif: rec.motif,
    type: rec.type,
    stars: rec.stars,
    edges: rec.edges,
    illustration: rec.illustration,
    anchor: rec.anchor,
    parent_share_id: rec.parent_share_id,
    catalog_version: rec.catalog_version,
    schema_version: rec.schema_version,
  };
}

export async function publishConstellationShare(params: {
  record: ConstellationRecord;
  stars: readonly StarRecord[];
  starVecMap: ReadonlyMap<StarID, Vec3>;
  origin: string;
  store: IndexedDBStore;
  repo: ConstellationRepository;
  expectedPendingShareId: string | null;
}): Promise<{
  record: ConstellationRecord;
  shareUrl: string;
  deleteToken: string;
  expiresInDays: number;
}> {
  const { record, stars, starVecMap, origin, store, repo, expectedPendingShareId } = params;

  let pending = await store.getSharePending(record.id);
  if ((pending?.share_id ?? null) !== expectedPendingShareId) {
    throw new Error("公開状況が変わりました。共有画面を開き直して内容を確認してください");
  }
  if (pending && isSharePendingExpired(pending)) {
    throw new Error("前回の公開要求は再送期限を過ぎています。復旧情報を保管してください");
  }

  if (!pending) {
    const current = await repo.get(record.id);
    if (!current || canonicalizeJson(toPublicSnapshot(current)) !== canonicalizeJson(toPublicSnapshot(record))) {
      throw new Error("星座の内容が変わりました。共有画面を開き直して確認してください");
    }
    const ogpRes = await renderOgpPngForConstellation(record, stars, starVecMap, origin);
    if (!ogpRes.ok) {
      throw new Error(ogpRes.error);
    }
    const clientId = await store.getOrCreateClientId(generateBase64Url128);
    pending = {
      key: `share:${record.id}`,
      local_id: record.id,
      share_id: generateBase64Url128(),
      delete_token: generateBase64Url256(),
      idempotency_key: generateBase64Url128(),
      client_id: clientId,
      constellation_snapshot: toPublicSnapshot(record),
      preview_png_base64: bytesToBase64(ogpRes.bytes),
      created_at_ms: Date.now(),
    };
    const latest = await repo.get(record.id);
    if (!latest || canonicalizeJson(toPublicSnapshot(latest)) !== canonicalizeJson(pending.constellation_snapshot)) {
      throw new Error("星座の内容が変わりました。共有画面を開き直して確認してください");
    }
    try {
      await store.saveSharePending(pending);
    } catch (err) {
      if (err instanceof DOMException && err.name === "ConstraintError") {
        throw new Error("別のタブで公開が開始されました。共有画面を開き直して確認してください");
      }
      throw err;
    }
  }

  const turnstileToken = await acquireTurnstileToken("share");
  if (isSharePendingExpired(pending)) {
    throw new Error("前回の公開要求は再送期限を過ぎています。復旧情報を保管してください");
  }
  if ((await store.getSharePending(record.id))?.share_id !== pending.share_id) {
    throw new Error("公開状況が変わりました。共有画面を開き直して確認してください");
  }

  try {
    const res = await fetch("/api/shares", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pending.delete_token}`,
        "Idempotency-Key": pending.idempotency_key,
      },
      body: JSON.stringify({
        share_id: pending.share_id,
        client_id: pending.client_id,
        turnstile_token: turnstileToken,
        constellation: pending.constellation_snapshot,
        preview_png_base64: pending.preview_png_base64,
      }),
    });

    if (res.status !== 200 && res.status !== 201) {
      const errBody = (await res.json().catch(() => null)) as ApiError | null;
      const errMsg = errBody?.error?.message ?? `共有に失敗しました (${res.status})`;
      if (res.status >= 400 && res.status < 500 && res.status !== 429) {
        await store.archiveSharePending(record.id, pending.share_id);
      }
      throw new Error(errMsg);
    }

    const data = (await res.json()) as PublishShareResponse;
    if (data.share_id !== pending.share_id) {
      throw new Error("共有応答のIDが一致しません。復旧情報を保管しています");
    }
    const publishedAt = new Date().toISOString();
    const publishedRecord: ConstellationRecord = {
      ...record,
      share_state: "PUBLISHED",
      share_id: data.share_id,
    };
    const tokenRecord: ShareTokenRecord = {
      share_id: data.share_id,
      delete_token: pending.delete_token,
      published_at: publishedAt,
    };

    await store.commitPublishedShare(publishedRecord, tokenRecord);
    const latest = await repo.get(record.id);
    if (!latest) {
      throw new Error("公開されました。元のローカル星座は削除されていますが、削除トークンは保管済みです");
    }

    return {
      record: latest,
      shareUrl: data.share_url,
      deleteToken: pending.delete_token,
      expiresInDays: data.expires_in_days,
    };
  } catch (err) {
    if (err instanceof Error) throw err;
    throw new Error("共有リクエスト中に通信エラーが発生しました");
  }
}

export async function revokeSharedConstellation(params: {
  shareId: string;
  deleteToken: string;
  store: IndexedDBStore;
  repo: ConstellationRepository;
}): Promise<void> {
  const { shareId, deleteToken, store, repo } = params;
  const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${deleteToken}`,
    },
  });

  if (res.status === 404) {
    // An earlier request may still be in flight; never discard the only secret.
    throw new Error("公開情報が見つかりません。削除トークンは保管しています");
  } else if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as ApiError | null;
    throw new Error(errBody?.error?.message ?? `公開停止に失敗しました (${res.status})`);
  }

  await store.deleteShareToken(shareId);
  const all = await repo.list();
  for (const rec of all) {
    if (rec.share_id === shareId) {
      await repo.update({
        ...rec,
        share_state: "REVOKED",
        share_id: null,
      });
    }
  }
}

export async function fetchSharedConstellation(shareId: string): Promise<FetchSharedResult> {
  try {
    const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: "GET",
    });
    if (!res.ok) {
      const errBody = (await res.json().catch(() => null)) as ApiError | null;
      return {
        ok: false,
        status: res.status,
        code: errBody?.error?.code ?? `HTTP_${res.status}`,
        message: errBody?.error?.message ?? "共有星座を取得できませんでした",
      };
    }
    const data = (await res.json()) as PublicConstellation;
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      status: 0,
      code: "NETWORK_ERROR",
      message: "サーバーに接続できませんでした",
    };
  }
}

export async function submitShareReport(
  shareId: string,
  reason: ReportReason,
  store: IndexedDBStore
): Promise<string> {
  const clientId = await store.getOrCreateClientId(generateBase64Url128);
  const turnstileToken = await acquireTurnstileToken("report");
  const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}/report`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: clientId,
      turnstile_token: turnstileToken,
      reason,
    }),
  });
  if (!res.ok) {
    const errBody = (await res.json().catch(() => null)) as ApiError | null;
    throw new Error(errBody?.error?.message ?? `通報に失敗しました (${res.status})`);
  }
  const data = (await res.json()) as { report_id: string };
  return data.report_id;
}
