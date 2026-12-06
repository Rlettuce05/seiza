import {
  exportConstellationsBackupJson,
  exportShareTokensBackupJson,
  importConstellationsBackupJson,
  importShareTokensBackupJson,
  MAX_BACKUP_JSON_BYTES,
  MAX_TOKEN_BACKUP_JSON_BYTES,
  type AvailableCatalog,
} from "../storage/backup";
import type { ConstellationRepository } from "../storage/constellation-repo";
import type { IndexedDBStore } from "../storage/indexeddb";

export interface BackupModalParams {
  repo: ConstellationRepository;
  idbStore: IndexedDBStore;
  catalog: AvailableCatalog;
  onConstellationsImported: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

function downloadJsonFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function showBackupModal(params: BackupModalParams): void {
  const { repo, idbStore, catalog, onConstellationsImported, onToast } = params;
  const existing = document.getElementById("backup-modal");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "backup-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "バックアップのエクスポートとインポート");

  const card = document.createElement("div");
  card.className = "modal-card";

  const title = document.createElement("h2");
  title.textContent = "バックアップ（エクスポート / インポート）";

  // Section 1: Local constellations (no secret tokens)
  const constSection = document.createElement("section");
  constSection.className = "backup-section";
  const constH = document.createElement("h3");
  constH.textContent = "ローカル星座データ";
  const constDesc = document.createElement("p");
  constDesc.textContent =
    "ブラウザ内に保存されている星座の線・名称・モチーフ・配置を JSON 形式で書出し／読込みします。削除用の秘密トークンは含まれません。";

  const constActions = document.createElement("div");
  constActions.className = "panel-actions";

  const exportConstBtn = document.createElement("button");
  exportConstBtn.type = "button";
  exportConstBtn.className = "is-primary";
  exportConstBtn.textContent = "星座データを書出す";
  exportConstBtn.setAttribute("aria-label", "ローカル星座データをJSONでエクスポート");
  exportConstBtn.addEventListener("click", async () => {
    try {
      const json = await exportConstellationsBackupJson(repo);
      const day = new Date().toISOString().slice(0, 10);
      downloadJsonFile(`hoshimusubi-constellations-${day}.json`, json);
      onToast("星座バックアップを書き出しました");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "書き出しに失敗しました", true);
    }
  });

  const importConstInput = document.createElement("input");
  importConstInput.type = "file";
  importConstInput.accept = ".json,application/json";
  importConstInput.className = "hidden";
  importConstInput.addEventListener("change", async () => {
    const file = importConstInput.files?.[0];
    importConstInput.value = "";
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_JSON_BYTES) throw new Error("バックアップファイルが上限（64 MiB）を超えています");
      const text = await file.text();
      const res = await importConstellationsBackupJson(text, repo, catalog);
      await onConstellationsImported();
      const suffix =
        res.reassignedIdCount > 0 ? `（ID重複 ${res.reassignedIdCount}件は新規採番）` : "";
      onToast(`${res.importedCount}件の星座を取り込みました${suffix}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "インポートに失敗しました", true);
    }
  });

  const importConstBtn = document.createElement("button");
  importConstBtn.type = "button";
  importConstBtn.textContent = "星座データを読込む";
  importConstBtn.setAttribute("aria-label", "JSONファイルからローカル星座をインポート");
  importConstBtn.addEventListener("click", () => importConstInput.click());

  constActions.append(exportConstBtn, importConstBtn, importConstInput);
  constSection.append(constH, constDesc, constActions);

  // Section 2: Secret delete tokens (separate operation with explicit warning)
  const tokenSection = document.createElement("section");
  tokenSection.className = "backup-section backup-section--danger";
  const tokenH = document.createElement("h3");
  tokenH.textContent = "削除用秘密トークン（取り扱い注意）";
  const tokenDesc = document.createElement("p");
  tokenDesc.textContent =
    "警告: このファイルには公開済み共有URLを取り消すための秘密トークンが含まれます。第三者に渡したり SNS 等へ公開しないでください。";

  const tokenActions = document.createElement("div");
  tokenActions.className = "panel-actions";

  const exportTokenBtn = document.createElement("button");
  exportTokenBtn.type = "button";
  exportTokenBtn.className = "is-danger";
  exportTokenBtn.textContent = "秘密トークンを書出す";
  exportTokenBtn.setAttribute("aria-label", "削除用秘密トークンをJSONでエクスポート");
  exportTokenBtn.addEventListener("click", async () => {
    try {
      const json = await exportShareTokensBackupJson(idbStore);
      const day = new Date().toISOString().slice(0, 10);
      downloadJsonFile(`hoshimusubi-share-tokens-${day}.json`, json);
      onToast("秘密トークンを書き出しました（厳重に保管してください）");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "書き出しに失敗しました", true);
    }
  });

  const importTokenInput = document.createElement("input");
  importTokenInput.type = "file";
  importTokenInput.accept = ".json,application/json";
  importTokenInput.className = "hidden";
  importTokenInput.addEventListener("change", async () => {
    const file = importTokenInput.files?.[0];
    importTokenInput.value = "";
    if (!file) return;
    try {
      if (file.size > MAX_TOKEN_BACKUP_JSON_BYTES) throw new Error("トークンバックアップファイルが上限（1 MiB）を超えています");
      const text = await file.text();
      const res = await importShareTokensBackupJson(text, idbStore);
      onToast(`${res.importedCount}件の秘密トークンを取り込みました（既存 ${res.alreadyPresentCount}件）`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : "トークンのインポートに失敗しました", true);
    }
  });

  const importTokenBtn = document.createElement("button");
  importTokenBtn.type = "button";
  importTokenBtn.textContent = "秘密トークンを読込む";
  importTokenBtn.setAttribute("aria-label", "秘密トークンJSONをインポート");
  importTokenBtn.addEventListener("click", () => importTokenInput.click());

  tokenActions.append(exportTokenBtn, importTokenBtn, importTokenInput);
  tokenSection.append(tokenH, tokenDesc, tokenActions);

  const footer = document.createElement("div");
  footer.className = "modal-footer";
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.textContent = "閉じる";
  closeBtn.setAttribute("aria-label", "バックアップモーダルを閉じる");
  footer.appendChild(closeBtn);

  const close = () => backdrop.remove();
  closeBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  card.append(title, constSection, tokenSection, footer);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}
