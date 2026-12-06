import { buildPostText, buildShareUrl, buildSnsShareUrls } from "../export/share-text";
import {
  canvasToPngBlob,
  renderConstellationExportCanvas,
  type ExportFormat,
  type ExportOptions,
} from "../export/star-chart-renderer";
import type { ConstellationRecord, StarID, StarRecord, Vec3 } from "../shared/types";

export interface ExportModalParams {
  record: ConstellationRecord;
  stars: readonly StarRecord[];
  starVecMap: ReadonlyMap<StarID, Vec3>;
  onToast: (msg: string, isError?: boolean) => void;
}

function canCopyPngToClipboard(): boolean {
  return (
    typeof ClipboardItem !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function"
  );
}

function canSharePngFile(): boolean {
  if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") {
    return false;
  }
  try {
    const dummy = new File([new Uint8Array([0])], "constellation.png", { type: "image/png" });
    return navigator.canShare({ files: [dummy] });
  } catch {
    return false;
  }
}

export function showExportModal(params: ExportModalParams): void {
  const { record, stars, starVecMap, onToast } = params;
  const existing = document.getElementById("export-modal");
  if (existing) existing.remove();

  const origin = window.location.origin;
  const opts: ExportOptions = {
    format: "card",
    illustrationOpacity: 0.85,
    showLines: true,
    showStarNames: false,
    showCoordinates: false,
    origin,
  };

  const backdrop = document.createElement("div");
  backdrop.id = "export-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "星座画像出力プレビュー");

  const card = document.createElement("div");
  card.className = "modal-card modal-card--wide";

  const header = document.createElement("div");
  header.className = "panel-header";
  const title = document.createElement("h2");
  title.textContent = `画像出力 — ${record.name}`;
  const closeTopBtn = document.createElement("button");
  closeTopBtn.type = "button";
  closeTopBtn.textContent = "×";
  closeTopBtn.setAttribute("aria-label", "画像出力モーダルを閉じる");
  header.append(title, closeTopBtn);

  // Format selector tabs
  const tabs = document.createElement("div");
  tabs.className = "export-tabs";
  const formats: Array<{ id: ExportFormat; label: string }> = [
    { id: "card", label: "星座カード (1200×1200)" },
    { id: "before_after", label: "Before / After (1600×900)" },
    { id: "portrait", label: "縦長画像 (1080×1920)" },
  ];
  const tabButtons = new Map<ExportFormat, HTMLButtonElement>();
  for (const f of formats) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = f.label;
    btn.classList.toggle("is-active", f.id === opts.format);
    btn.setAttribute("aria-label", `${f.label}形式を選択`);
    btn.addEventListener("click", () => {
      opts.format = f.id;
      for (const [k, b] of tabButtons.entries()) {
        b.classList.toggle("is-active", k === opts.format);
      }
      redrawPreview();
    });
    tabButtons.set(f.id, btn);
    tabs.appendChild(btn);
  }

  // Preview canvas holder
  const previewWrap = document.createElement("div");
  previewWrap.className = "export-preview-wrap";
  let currentCanvas: HTMLCanvasElement | null = null;

  // Temporary adjustment controls
  const controls = document.createElement("div");
  controls.className = "export-controls";

  const opacityWrap = document.createElement("label");
  opacityWrap.className = "export-opacity-control";
  const opacityLabel = document.createElement("span");
  opacityLabel.textContent = "星座絵の不透明度: 85%";
  const opacityInput = document.createElement("input");
  opacityInput.type = "range";
  opacityInput.min = "0";
  opacityInput.max = "100";
  opacityInput.step = "5";
  opacityInput.value = "85";
  opacityInput.setAttribute("aria-label", "出力画像の星座絵不透明度");
  opacityInput.addEventListener("input", () => {
    const pct = Number(opacityInput.value);
    opts.illustrationOpacity = pct / 100;
    opacityLabel.textContent = `星座絵の不透明度: ${pct}%`;
    redrawPreview();
  });
  opacityWrap.append(opacityLabel, opacityInput);

  const togglesRow = document.createElement("div");
  togglesRow.className = "export-toggles";

  const makeCheck = (label: string, checked: boolean, onChange: (val: boolean) => void) => {
    const lbl = document.createElement("label");
    lbl.className = "export-check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = checked;
    cb.addEventListener("change", () => onChange(cb.checked));
    lbl.append(cb, document.createTextNode(label));
    return lbl;
  };

  togglesRow.append(
    makeCheck("星座線", opts.showLines, (v) => {
      opts.showLines = v;
      redrawPreview();
    }),
    makeCheck("主要恒星名", opts.showStarNames, (v) => {
      opts.showStarNames = v;
      redrawPreview();
    }),
    makeCheck("中心座標 (赤経・赤緯)", opts.showCoordinates, (v) => {
      opts.showCoordinates = v;
      redrawPreview();
    })
  );

  controls.append(opacityWrap, togglesRow);

  // Post text editor
  const postWrap = document.createElement("div");
  postWrap.className = "export-post-wrap";
  const postLabel = document.createElement("label");
  postLabel.textContent = "投稿用テキスト（編集可能）";
  const postTextarea = document.createElement("textarea");
  postTextarea.rows = 4;
  postTextarea.value = buildPostText(record, origin);
  postTextarea.setAttribute("aria-label", "SNS投稿用テキスト");
  postWrap.append(postLabel, postTextarea);

  // Action buttons
  const actions = document.createElement("div");
  actions.className = "export-actions";

  const downloadBtn = document.createElement("button");
  downloadBtn.type = "button";
  downloadBtn.className = "is-primary";
  downloadBtn.textContent = "PNGを保存";
  downloadBtn.setAttribute("aria-label", "PNG画像をダウンロード保存");
  downloadBtn.addEventListener("click", async () => {
    if (!currentCanvas) return;
    try {
      const blob = await canvasToPngBlob(currentCanvas);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `hoshimusubi_${record.name}_${opts.format}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onToast("PNG画像を保存しました");
    } catch (err) {
      onToast(err instanceof Error ? err.message : "PNG保存に失敗しました", true);
    }
  });
  actions.appendChild(downloadBtn);

  if (canCopyPngToClipboard()) {
    const copyImgBtn = document.createElement("button");
    copyImgBtn.type = "button";
    copyImgBtn.textContent = "画像をコピー";
    copyImgBtn.setAttribute("aria-label", "PNG画像をクリップボードへコピー");
    copyImgBtn.addEventListener("click", async () => {
      if (!currentCanvas) return;
      try {
        const item = new ClipboardItem({ "image/png": canvasToPngBlob(currentCanvas) });
        await navigator.clipboard.write([item]);
        onToast("画像をクリップボードにコピーしました（SNS投稿欄に貼り付けできます）");
      } catch {
        onToast("画像のコピーに失敗しました。「PNGを保存」をご利用ください", true);
      }
    });
    actions.appendChild(copyImgBtn);
  }

  if (canSharePngFile()) {
    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.textContent = "OS共有";
    shareBtn.setAttribute("aria-label", "OSの共有機能でPNGを共有");
    shareBtn.addEventListener("click", async () => {
      if (!currentCanvas) return;
      try {
        const blob = await canvasToPngBlob(currentCanvas);
        const file = new File([blob], `hoshimusubi_${record.name}_${opts.format}.png`, {
          type: "image/png",
        });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({
            files: [file],
            text: postTextarea.value,
          });
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        onToast("共有に失敗しました", true);
      }
    });
    actions.appendChild(shareBtn);
  }

  const copyTextBtn = document.createElement("button");
  copyTextBtn.type = "button";
  copyTextBtn.textContent = "投稿テキストをコピー";
  copyTextBtn.setAttribute("aria-label", "投稿用テキストをクリップボードへコピー");
  copyTextBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(postTextarea.value);
      onToast("投稿テキストをコピーしました");
    } catch {
      onToast("クリップボードへのコピーに失敗しました", true);
    }
  });

  const copyUrlBtn = document.createElement("button");
  copyUrlBtn.type = "button";
  copyUrlBtn.textContent = "URLをコピー";
  copyUrlBtn.setAttribute("aria-label", "URLをクリップボードへコピー");
  copyUrlBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(buildShareUrl(record, origin));
      onToast("URLをコピーしました");
    } catch {
      onToast("URLのコピーに失敗しました", true);
    }
  });

  const closeFooterBtn = document.createElement("button");
  closeFooterBtn.type = "button";
  closeFooterBtn.textContent = "閉じる";
  closeFooterBtn.setAttribute("aria-label", "画像出力モーダルを閉じる");

  actions.append(copyTextBtn, copyUrlBtn, closeFooterBtn);

  // SNS Direct Share Section (X, Threads, Facebook)
  const snsWrap = document.createElement("div");
  snsWrap.className = "export-sns-wrap";
  const snsTitle = document.createElement("div");
  snsTitle.className = "export-sns-label";
  snsTitle.textContent = "主要SNSで共有";

  const snsButtons = document.createElement("div");
  snsButtons.className = "export-sns-buttons";

  const snsSpecs: Array<{ key: "x" | "threads" | "facebook"; label: string; aria: string }> = [
    { key: "x", label: "X で共有", aria: "X（旧Twitter）の投稿画面を開く" },
    { key: "threads", label: "Threads で共有", aria: "Threadsの投稿画面を開く" },
    { key: "facebook", label: "Facebook で共有", aria: "Facebookの共有画面を開く" },
  ];

  for (const spec of snsSpecs) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "export-sns-btn";
    btn.textContent = spec.label;
    btn.setAttribute("aria-label", spec.aria);
    btn.addEventListener("click", () => {
      const urls = buildSnsShareUrls(postTextarea.value, buildShareUrl(record, origin));
      window.open(urls[spec.key], "_blank", "noopener,noreferrer");
    });
    snsButtons.appendChild(btn);
  }

  const snsHint = document.createElement("p");
  snsHint.className = "export-sns-hint";
  snsHint.textContent =
    "※投稿画面では画像は自動添付されません。「画像をコピー」して貼り付けるか、「PNGを保存」して添付してください。";

  snsWrap.append(snsTitle, snsButtons, snsHint);

  function redrawPreview(): void {
    const canvas = renderConstellationExportCanvas(record, stars, starVecMap, opts);
    canvas.className = "export-preview-canvas";
    previewWrap.innerHTML = "";
    previewWrap.appendChild(canvas);
    currentCanvas = canvas;
  }

  const close = () => backdrop.remove();
  closeTopBtn.addEventListener("click", close);
  closeFooterBtn.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });

  card.append(header, tabs, previewWrap, controls, postWrap, snsWrap, actions);
  backdrop.appendChild(card);
  document.body.appendChild(backdrop);

  redrawPreview();
}
