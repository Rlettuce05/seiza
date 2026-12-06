import { submitShareReport, type ReportReason } from "../editor/share-client";
import type { IndexedDBStore } from "../storage/indexeddb";

const REASON_OPTIONS: ReadonlyArray<{ code: ReportReason; label: string }> = [
  { code: "SPAM", label: "スパム・機械的な大量投稿" },
  { code: "INAPPROPRIATE", label: "不適切な表現・公序良俗違反" },
  { code: "COPYRIGHT", label: "著作権・権利侵害の疑い" },
  { code: "OTHER", label: "その他" },
];

export function showReportModal(
  shareId: string,
  store: IndexedDBStore,
  onToast: (msg: string, isError?: boolean) => void
): void {
  const existing = document.getElementById("report-modal");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "report-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "共有星座の通報");

  const card = document.createElement("div");
  card.className = "modal-card";

  const title = document.createElement("h2");
  title.textContent = "共有星座を通報";
  const desc = document.createElement("p");
  desc.textContent =
    "不適切な共有内容を通報します。なお、星座線の抽象性やモチーフの類似度の低さは削除対象となりません。";

  let selectedReason: ReportReason = "SPAM";
  const form = document.createElement("div");
  form.className = "report-options";

  for (const opt of REASON_OPTIONS) {
    const lbl = document.createElement("label");
    lbl.className = "export-check";
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "report-reason";
    radio.value = opt.code;
    radio.checked = opt.code === selectedReason;
    radio.addEventListener("change", () => {
      if (radio.checked) selectedReason = opt.code;
    });
    lbl.append(radio, document.createTextNode(opt.label));
    form.appendChild(lbl);
  }

  const footer = document.createElement("div");
  footer.className = "modal-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.textContent = "キャンセル";
  cancelBtn.setAttribute("aria-label", "通報をキャンセル");

  const submitBtn = document.createElement("button");
  submitBtn.type = "button";
  submitBtn.className = "is-danger";
  submitBtn.textContent = "通報を送信";
  submitBtn.setAttribute("aria-label", "選択した理由で通報を送信");

  const close = () => backdrop.remove();
  cancelBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  submitBtn.addEventListener("click", async () => {
    submitBtn.disabled = true;
    submitBtn.textContent = "送信中…";
    try {
      await submitShareReport(shareId, selectedReason, store);
      close();
      onToast("通報を受け付けました。ご協力ありがとうございます");
    } catch (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = "通報を送信";
      onToast(err instanceof Error ? err.message : "通報の送信に失敗しました", true);
    }
  });

  footer.append(cancelBtn, submitBtn);
  card.append(title, desc, form, footer);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);
}
