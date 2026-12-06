import {
  isSharePendingExpired,
  publishConstellationShare,
  revokeSharedConstellation,
} from "../editor/share-client";
import { buildPostText, buildSnsShareUrls } from "../export/share-text";
import { renderConstellationExportCanvas } from "../export/star-chart-renderer";
import type { ConstellationRecord, StarID, StarRecord, Vec3 } from "../shared/types";
import type { ConstellationRepository } from "../storage/constellation-repo";
import type { IndexedDBStore } from "../storage/indexeddb";
import { showConfirmDialog } from "./credits-modal";

export interface ShareModalParams {
  record: ConstellationRecord;
  stars: readonly StarRecord[];
  starVecMap: ReadonlyMap<StarID, Vec3>;
  store: IndexedDBStore;
  repo: ConstellationRepository;
  onUpdated: () => Promise<void>;
  onToast: (msg: string, isError?: boolean) => void;
}

export function showShareModal(params: ShareModalParams): void {
  const { stars, starVecMap, store, repo, onUpdated, onToast } = params;
  let currentRecord = params.record;

  const existing = document.getElementById("share-modal");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "share-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "共有URL管理");

  const card = document.createElement("div");
  card.className = "modal-card modal-card--wide";

  const close = () => backdrop.remove();
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  async function renderContent(): Promise<void> {
    card.innerHTML = "";
    const origin = window.location.origin;

    const header = document.createElement("div");
    header.className = "panel-header";
    const h2 = document.createElement("h2");
    h2.textContent = `共有URL — ${currentRecord.name}`;
    const closeTop = document.createElement("button");
    closeTop.type = "button";
    closeTop.textContent = "×";
    closeTop.setAttribute("aria-label", "共有モーダルを閉じる");
    closeTop.addEventListener("click", close);
    header.append(h2, closeTop);
    card.appendChild(header);

    const tokens = await store.listShareTokens();
    const pending = await store.getSharePending(currentRecord.id);
    const pendingExpired = pending ? isSharePendingExpired(pending) : false;
    const activeToken =
      currentRecord.share_state === "PUBLISHED" && currentRecord.share_id
        ? tokens.find((t) => t.share_id === currentRecord.share_id) ?? null
        : null;

    if (currentRecord.share_state === "PUBLISHED" && currentRecord.share_id) {
      const shareUrl = `${origin}/s/${currentRecord.share_id}`;
      const sec = document.createElement("section");
      sec.className = "backup-section";
      sec.innerHTML = `
        <h3>公開中の共有URL</h3>
        <p>この共有URLは最終閲覧日から180日間保持されます。ローカル側で拡大率や回転を変更しても、公開済みの内容には自動反映されません。</p>
      `;

      const urlInput = document.createElement("input");
      urlInput.type = "text";
      urlInput.readOnly = true;
      urlInput.value = shareUrl;
      urlInput.className = "share-url-input";
      urlInput.setAttribute("aria-label", "発行済み共有URL");

      const row = document.createElement("div");
      row.className = "panel-actions";

      const copyUrlBtn = document.createElement("button");
      copyUrlBtn.type = "button";
      copyUrlBtn.className = "is-primary";
      copyUrlBtn.textContent = "URLをコピー";
      copyUrlBtn.setAttribute("aria-label", "共有URLをコピー");
      copyUrlBtn.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(shareUrl);
          onToast("共有URLをコピーしました");
        } catch {
          onToast("コピーに失敗しました", true);
        }
      });

      const postText = buildPostText(currentRecord, origin);
      const sns = buildSnsShareUrls(postText, shareUrl);
      const xBtn = document.createElement("button");
      xBtn.type = "button";
      xBtn.textContent = "X で共有";
      xBtn.setAttribute("aria-label", "Xで共有URLを投稿");
      xBtn.addEventListener("click", () => window.open(sns.x, "_blank", "noopener,noreferrer"));

      const threadsBtn = document.createElement("button");
      threadsBtn.type = "button";
      threadsBtn.textContent = "Threads で共有";
      threadsBtn.setAttribute("aria-label", "Threadsで共有URLを投稿");
      threadsBtn.addEventListener("click", () =>
        window.open(sns.threads, "_blank", "noopener,noreferrer")
      );

      const fbBtn = document.createElement("button");
      fbBtn.type = "button";
      fbBtn.textContent = "Facebook で共有";
      fbBtn.setAttribute("aria-label", "Facebookで共有URLを投稿");
      fbBtn.addEventListener("click", () =>
        window.open(sns.facebook, "_blank", "noopener,noreferrer")
      );

      row.append(copyUrlBtn, xBtn, threadsBtn, fbBtn);
      sec.append(urlInput, row);

      if (activeToken) {
        const tokBox = document.createElement("div");
        tokBox.className = "share-token-box";
        const tokNote = document.createElement("p");
        tokNote.textContent =
          "削除用秘密トークン（再発行はできません。別端末で公開停止する場合は控えておいてください）：";
        const tokActions = document.createElement("div");
        tokActions.className = "panel-actions";

        const copyTokBtn = document.createElement("button");
        copyTokBtn.type = "button";
        copyTokBtn.textContent = "削除トークンをコピー";
        copyTokBtn.setAttribute("aria-label", "削除用秘密トークンをコピー");
        copyTokBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(activeToken.delete_token);
            onToast("削除トークンをコピーしました（第三者に共有しないでください）");
          } catch {
            onToast("コピーに失敗しました", true);
          }
        });

        const revokeBtn = document.createElement("button");
        revokeBtn.type = "button";
        revokeBtn.className = "is-danger";
        revokeBtn.textContent = "公開を停止する";
        revokeBtn.setAttribute("aria-label", "この共有URLの公開を停止");
        revokeBtn.addEventListener("click", async () => {
          const ok = await showConfirmDialog(
            "公開の停止",
            "この共有URLとOGP画像をサーバーから削除します。一度停止すると同じURLは復活できません。よろしいですか？",
            "公開を停止する"
          );
          if (!ok) return;
          try {
            await revokeSharedConstellation({
              shareId: currentRecord.share_id!,
              deleteToken: activeToken.delete_token,
              store,
              repo,
            });
            const refreshed = await repo.get(currentRecord.id);
            if (refreshed) currentRecord = refreshed;
            await onUpdated();
            onToast("共有URLの公開を停止しました");
            await renderContent();
          } catch (err) {
            onToast(err instanceof Error ? err.message : "公開停止に失敗しました", true);
          }
        });

        tokActions.append(copyTokBtn, revokeBtn);
        tokBox.append(tokNote, tokActions);
        sec.appendChild(tokBox);
      }

      card.appendChild(sec);
    }

    // Publish new share URL section
    const pubSec = document.createElement("section");
    pubSec.className = "backup-section";
    const pubTitle = document.createElement("h3");
    pubTitle.textContent = pending
      ? "前回の未完了の公開要求"
      : currentRecord.share_state === "PUBLISHED" ? "現在の調整状態で新しく共有URLを発行" : "共有URLを発行する";

    const previewWrap = document.createElement("div");
    previewWrap.className = "export-preview-wrap";
    if (pending) {
      const preview = document.createElement("img");
      preview.className = "export-preview-canvas";
      preview.alt = "前回の公開要求に保存されたプレビュー画像";
      preview.src = `data:image/png;base64,${pending.preview_png_base64}`;
      previewWrap.appendChild(preview);
    } else {
      const ogpCanvas = renderConstellationExportCanvas(
        currentRecord, stars, starVecMap,
        { format: "ogp", illustrationOpacity: 0.85, showLines: true, showStarNames: false, showCoordinates: false, origin },
        { width: 600, height: 315 }
      );
      ogpCanvas.className = "export-preview-canvas";
      previewWrap.appendChild(ogpCanvas);
    }

    const notice = document.createElement("p");
    notice.textContent = pending
      ? `前回の公開結果は未確認です。上の画像と、星座名「${String(pending.constellation_snapshot.name ?? "")}」・モチーフ「${String(pending.constellation_snapshot.motif ?? "")}」を含む当時の内容を再送します。現在の編集内容とは異なる場合があります。${pendingExpired ? "再送期限を過ぎたため、復旧情報を保管してください。" : ""}`
      : "公開されるデータ：星座名・モチーフ・結線・星座絵・配置・OGPプレビュー画像（最終閲覧から180日保持。第三者による閲覧・保存・派生作成が行われる場合があります）。端末情報や他の非公開星座は公開されません。";

    const agreeLabel = document.createElement("label");
    agreeLabel.className = "export-check";
    const agreeCheck = document.createElement("input");
    agreeCheck.type = "checkbox";
    agreeCheck.setAttribute("aria-label", "公開内容と規約に同意する");
    agreeLabel.append(agreeCheck, document.createTextNode("上記の内容を確認し、公開に同意します"));

    const publishBtn = document.createElement("button");
    publishBtn.type = "button";
    publishBtn.className = "is-primary";
    publishBtn.disabled = true;
    const publishLabel = pending ? "前回の公開を再確認・再送" : "共有URLを発行する";
    publishBtn.textContent = publishLabel;
    publishBtn.setAttribute("aria-label", "サーバーへ登録して共有URLを発行");

    agreeCheck.addEventListener("change", () => {
      publishBtn.disabled = !agreeCheck.checked || pendingExpired;
    });

    publishBtn.addEventListener("click", async () => {
      publishBtn.disabled = true;
      publishBtn.textContent = "発行中…";
      try {
        const res = await publishConstellationShare({
          record: currentRecord,
          stars,
          starVecMap,
          origin,
          store,
          repo,
          expectedPendingShareId: pending?.share_id ?? null,
        });
        currentRecord = res.record;
        await onUpdated();
        onToast("共有URLを発行しました");
        await renderContent();
      } catch (err) {
        onToast(err instanceof Error ? err.message : "共有URLの発行に失敗しました", true);
        await renderContent();
      }
    });

    const pubActions = document.createElement("div");
    pubActions.className = "panel-actions";
    pubActions.style.marginTop = "10px";
    pubActions.appendChild(publishBtn);
    if (pending) {
      const archiveBtn = document.createElement("button");
      archiveBtn.type = "button";
      archiveBtn.textContent = "復旧情報を保管";
      archiveBtn.setAttribute("aria-label", "前回の削除トークンを保管し、新しい公開要求を作成できるようにする");
      archiveBtn.addEventListener("click", async () => {
        archiveBtn.disabled = true;
        try {
          const saved = await store.archiveSharePending(currentRecord.id, pending.share_id);
          onToast(saved ? "削除トークンを公開履歴に保管しました。公開済みかは確認できていません" : "公開状況が変わりました。再確認してください");
          await renderContent();
        } catch (err) {
          archiveBtn.disabled = false;
          onToast(err instanceof Error ? err.message : "復旧情報を保管できませんでした", true);
        }
      });
      pubActions.appendChild(archiveBtn);
    }
    pubSec.append(pubTitle, previewWrap, notice, agreeLabel, pubActions);
    card.appendChild(pubSec);

    // Past published tokens list (allows independent revocation of any past share_id - SHARE-02)
    if (tokens.length > 0) {
      const histSec = document.createElement("section");
      histSec.className = "backup-section";
      const histH = document.createElement("h3");
      histH.textContent = `この端末の公開・復旧情報 (${tokens.length})`;
      histSec.appendChild(histH);
      const histNote = document.createElement("p");
      histNote.textContent = "復旧情報には、公開の成否が確認できていない URL も含まれます。";
      histSec.appendChild(histNote);

      for (const t of tokens) {
        const item = document.createElement("div");
        item.className = "share-history-item";
        const info = document.createElement("span");
        info.className = "share-history-id";
        info.textContent = `/s/${t.share_id} (${t.published_at.slice(0, 10)})`;

        const btns = document.createElement("div");
        btns.className = "list-item-actions";

        const copyTok = document.createElement("button");
        copyTok.type = "button";
        copyTok.textContent = "トークンコピー";
        copyTok.setAttribute("aria-label", `${t.share_id}の削除トークンをコピー`);
        copyTok.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(t.delete_token);
            onToast("削除トークンをコピーしました");
          } catch {
            onToast("コピーに失敗しました", true);
          }
        });

        const stopBtn = document.createElement("button");
        stopBtn.type = "button";
        stopBtn.className = "is-danger";
        stopBtn.textContent = "停止";
        stopBtn.setAttribute("aria-label", `${t.share_id}の公開を停止`);
        stopBtn.addEventListener("click", async () => {
          const ok = await showConfirmDialog(
            "過去の公開を停止",
            `共有ID「${t.share_id}」の公開を停止しますか？`,
            "停止する"
          );
          if (!ok) return;
          try {
            await revokeSharedConstellation({
              shareId: t.share_id,
              deleteToken: t.delete_token,
              store,
              repo,
            });
            const refreshed = await repo.get(currentRecord.id);
            if (refreshed) currentRecord = refreshed;
            await onUpdated();
            onToast(`公開 ${t.share_id} を停止しました`);
            await renderContent();
          } catch (err) {
            onToast(err instanceof Error ? err.message : "公開停止に失敗しました", true);
          }
        });

        btns.append(copyTok, stopBtn);
        item.append(info, btns);
        histSec.appendChild(item);
      }
      card.appendChild(histSec);
    }

    const footer = document.createElement("div");
    footer.className = "modal-footer";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "閉じる";
    closeBtn.setAttribute("aria-label", "共有モーダルを閉じる");
    closeBtn.addEventListener("click", close);
    footer.appendChild(closeBtn);
    card.appendChild(footer);
  }

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
  void renderContent();
}
