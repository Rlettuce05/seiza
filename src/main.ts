import "./styles/main.css";
import { EditorState } from "./editor/editor-state";
import { GenerationClient, type GenerationUiState } from "./editor/generation-client";
import {
  DRAG_THRESHOLD_PX,
  findHitConstellations,
  findNearestEditingEdge,
  findNearestStar,
  getHitRadii,
  visiblePolylines,
  type ScreenSegment2D,
} from "./editor/hit-test";
import { fetchSharedConstellation } from "./editor/share-client";
import { ConstellationIndex } from "./shared/constellation-matcher";
import { generateUlid, normalizeGraph } from "./shared/graph";
import { isValidBase64Url128 } from "./shared/ids";
import {
  computeAnchor,
  computeCanisArcAnchor,
  normalizeAngleRad,
  sampleGreatCircleArc,
} from "./shared/projection";
import {
  CATALOG_VERSION,
  MAX_EDGES,
  SCHEMA_VERSION,
  type CatalogManifest,
  type ConstellationRecord,
  type Edge,
  type ExistingConstellationDef,
  type ExistingIllustrationEntry,
  type PublicConstellation,
  type StarRecord,
} from "./shared/types";
import { SkyScene, WebGL2UnsupportedError } from "./sky/sky-scene";
import {
  IndexedDBConstellationRepository,
  IndexedDBStore,
} from "./storage/indexeddb";
import { showBackupModal } from "./ui/backup-modal";
import { showConfirmDialog, showCreditsModal } from "./ui/credits-modal";
import { showExportModal } from "./ui/export-modal";
import { LabelsOverlay } from "./ui/labels-overlay";
import { showReportModal } from "./ui/report-modal";
import { showShareModal } from "./ui/share-modal";

interface PointerTrack {
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  maxDist: number;
}

const REDUCED_MOTION_QUERY = window.matchMedia("(prefers-reduced-motion: reduce)");

function isReducedMotion(): boolean {
  return REDUCED_MOTION_QUERY.matches;
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load ${url}: ${res.status}`);
  }
  return (await res.json()) as T;
}

function showWebGLFallback(root: HTMLElement, message: string): void {
  const wrap = document.createElement("div");
  wrap.className = "webgl-fallback";
  const card = document.createElement("div");
  card.className = "webgl-fallback-card";
  const p = document.createElement("p");
  p.textContent = message;
  card.appendChild(p);
  wrap.appendChild(card);
  root.appendChild(wrap);
}

async function bootstrap(): Promise<void> {
  const root = document.getElementById("app");
  if (!root) return;
  root.className = "app-root";

  let stars: StarRecord[];
  let existingDefs: ExistingConstellationDef[];
  let existingIllustrations: ExistingIllustrationEntry[];
  let manifest: CatalogManifest | null = null;

  try {
    [stars, existingDefs, existingIllustrations, manifest] = await Promise.all([
      fetchJson<StarRecord[]>("/data/stars.v1.json"),
      fetchJson<ExistingConstellationDef[]>("/data/constellations.v1.json"),
      fetchJson<ExistingIllustrationEntry[]>("/data/existing-illustrations.v1.json"),
      fetchJson<CatalogManifest>("/data/manifest.v1.json").catch(() => null),
    ]);
  } catch (err) {
    showWebGLFallback(root, `天体データの読み込みに失敗しました: ${String(err)}`);
    return;
  }

  let skyScene: SkyScene;
  try {
    skyScene = new SkyScene({ container: root, stars });
  } catch (err) {
    if (err instanceof WebGL2UnsupportedError) {
      showWebGLFallback(root, err.message);
      return;
    }
    throw err;
  }

  const constellationIndex = new ConstellationIndex(existingDefs);
  const illustrationByKey = new Map<string, ExistingIllustrationEntry>();
  for (const entry of existingIllustrations) {
    illustrationByKey.set(entry.key, entry);
  }

  const brightNamedStars = stars
    .filter((s) => s.name !== null && s.magnitude <= 2.8)
    .sort((a, b) => a.magnitude - b.magnitude)
    .slice(0, 60);

  const editor = new EditorState();
  const idbStore = new IndexedDBStore();
  const repo = new IndexedDBConstellationRepository(idbStore);
  const labelsOverlay = new LabelsOverlay(root);

  let savedRecords: ConstellationRecord[] = [];
  let selectedConstellationId: string | null = null;
  let overlapCandidates: ConstellationRecord[] = [];
  let overlapIndex = 0;

  let viewingShare: PublicConstellation | null = null;
  let viewingRecord: ConstellationRecord | null = null;
  let editorParentShareId: string | null = null;

  let showSavedLines = true;
  let showIllustrations = true;
  let showStarNames = false;
  let listOpen = false;

  // --- UI Construction ---
  const topLeft = document.createElement("div");
  topLeft.className = "hud-top-left";
  topLeft.innerHTML = `
    <div class="brand-badge">
      <span class="brand-title">星むすび</span>
      <span class="brand-sub">HOSHIMUSUBI</span>
    </div>
  `;
  const creditsBtn = document.createElement("button");
  creditsBtn.type = "button";
  creditsBtn.textContent = "出典";
  creditsBtn.setAttribute("aria-label", "データ出典とライセンスを表示");
  creditsBtn.addEventListener("click", () => showCreditsModal(manifest));
  topLeft.appendChild(creditsBtn);

  const topRight = document.createElement("div");
  topRight.className = "hud-top-right";

  const toggleLinesBtn = document.createElement("button");
  toggleLinesBtn.type = "button";
  toggleLinesBtn.className = "is-active";
  toggleLinesBtn.textContent = "星座線";
  toggleLinesBtn.setAttribute("aria-label", "星座線の表示を切り替え");

  const toggleIllusBtn = document.createElement("button");
  toggleIllusBtn.type = "button";
  toggleIllusBtn.className = "is-active";
  toggleIllusBtn.textContent = "星座絵";
  toggleIllusBtn.setAttribute("aria-label", "星座絵の表示を切り替え");

  const toggleStarsBtn = document.createElement("button");
  toggleStarsBtn.type = "button";
  toggleStarsBtn.textContent = "星名";
  toggleStarsBtn.setAttribute("aria-label", "恒星名の表示を切り替え");

  const toggleListBtn = document.createElement("button");
  toggleListBtn.type = "button";
  toggleListBtn.textContent = "一覧 (0)";
  toggleListBtn.setAttribute("aria-label", "作成した星座一覧を開く");

  topRight.append(toggleLinesBtn, toggleIllusBtn, toggleStarsBtn, toggleListBtn);

  // Bottom bar
  const bottomCenter = document.createElement("div");
  bottomCenter.className = "hud-bottom-center";

  const genStatusBar = document.createElement("div");
  genStatusBar.className = "gen-status-bar hidden";
  genStatusBar.setAttribute("role", "status");
  genStatusBar.setAttribute("aria-live", "polite");

  const overlapChip = document.createElement("div");
  overlapChip.className = "overlap-chip hidden";
  const overlapPrevBtn = document.createElement("button");
  overlapPrevBtn.type = "button";
  overlapPrevBtn.textContent = "‹";
  overlapPrevBtn.setAttribute("aria-label", "前の重なり星座を選択");
  const overlapText = document.createElement("span");
  const overlapNextBtn = document.createElement("button");
  overlapNextBtn.type = "button";
  overlapNextBtn.textContent = "›";
  overlapNextBtn.setAttribute("aria-label", "次の重なり星座を選択");
  overlapChip.append(overlapPrevBtn, overlapText, overlapNextBtn);

  const editBar = document.createElement("div");
  editBar.className = "edit-bar";

  const connectModeBtn = document.createElement("button");
  connectModeBtn.type = "button";
  connectModeBtn.className = "is-active";
  connectModeBtn.textContent = "結ぶ";
  connectModeBtn.setAttribute("aria-label", "恒星を線で結ぶモード");

  const deleteModeBtn = document.createElement("button");
  deleteModeBtn.type = "button";
  deleteModeBtn.className = "is-danger";
  deleteModeBtn.textContent = "線を消す";
  deleteModeBtn.setAttribute("aria-label", "星座線を個別に削除するモード");

  const undoBtn = document.createElement("button");
  undoBtn.type = "button";
  undoBtn.textContent = "戻す";
  undoBtn.setAttribute("aria-label", "直前の編集を取り消す");

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.textContent = "リセット";
  resetBtn.setAttribute("aria-label", "編集中の星座線をすべて消去");

  const edgeCounter = document.createElement("span");
  edgeCounter.className = "edge-counter";
  edgeCounter.textContent = `0 / ${MAX_EDGES}`;

  const generateBtn = document.createElement("button");
  generateBtn.type = "button";
  generateBtn.className = "is-primary";
  generateBtn.textContent = "星座をつくる";
  generateBtn.setAttribute("aria-label", "結んだ星から星座を判定・生成");

  editBar.append(connectModeBtn, deleteModeBtn, undoBtn, resetBtn, edgeCounter, generateBtn);

  const viewBar = document.createElement("div");
  viewBar.className = "view-bar hidden";

  bottomCenter.append(genStatusBar, overlapChip, editBar, viewBar);

  // Selected Constellation Panel
  const selectedPanel = document.createElement("section");
  selectedPanel.className = "selected-panel hidden";
  selectedPanel.setAttribute("aria-label", "選択中の星座の詳細と調整");

  // List Drawer
  const listDrawer = document.createElement("aside");
  listDrawer.className = "list-drawer hidden";
  listDrawer.setAttribute("aria-label", "保存済み星座一覧");

  // Toast
  const toastEl = document.createElement("div");
  toastEl.className = "toast hidden";
  toastEl.setAttribute("role", "status");
  toastEl.setAttribute("aria-live", "polite");

  root.append(topLeft, topRight, bottomCenter, selectedPanel, listDrawer, toastEl);

  let toastTimer: number | null = null;
  function showToast(msg: string, isError = false): void {
    toastEl.textContent = msg;
    toastEl.classList.toggle("is-error", isError);
    toastEl.classList.remove("hidden");
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      toastEl.classList.add("hidden");
    }, 3200);
  }

  let genClient!: GenerationClient;

  function persistDraftAsync(): void {
    const edges = editor.getEdges().map((e) => [e[0], e[1]] as Edge);
    void idbStore.saveEditorDraft(edges, editorParentShareId).catch(() => {
      showToast("編集中の星座線を保存できませんでした", true);
    });
  }

  function renderGenerationStatus(uiState: GenerationUiState): void {
    if (uiState.phase === "IDLE") {
      genStatusBar.classList.add("hidden");
      genStatusBar.innerHTML = "";
      refreshEditorUI();
      return;
    }

    genStatusBar.classList.remove("hidden");
    const isErr = uiState.phase === "ERROR" || uiState.phase === "QUOTA_EXHAUSTED";
    genStatusBar.classList.toggle("is-error", isErr);
    genStatusBar.innerHTML = "";

    const msgSpan = document.createElement("span");
    msgSpan.textContent = uiState.message;
    genStatusBar.appendChild(msgSpan);

    if (uiState.canCancel) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "is-danger";
      cancelBtn.textContent = "キャンセル";
      cancelBtn.setAttribute("aria-label", "生成ジョブをキャンセル");
      cancelBtn.addEventListener("click", () => {
        void genClient.cancelActive();
      });
      genStatusBar.appendChild(cancelBtn);
    }

    if (uiState.canRecheck) {
      const recheckBtn = document.createElement("button");
      recheckBtn.type = "button";
      recheckBtn.className = "is-primary";
      recheckBtn.textContent = "状態を再確認";
      recheckBtn.setAttribute("aria-label", "生成ジョブの状態を再確認");
      recheckBtn.addEventListener("click", () => {
        void genClient.recheckPending();
      });
      genStatusBar.appendChild(recheckBtn);
    }

    if (uiState.canDiscard) {
      const discardBtn = document.createElement("button");
      discardBtn.type = "button";
      discardBtn.className = "is-danger";
      discardBtn.textContent = "破棄";
      discardBtn.setAttribute("aria-label", "未完了の生成ジョブを破棄して編集に戻る");
      discardBtn.addEventListener("click", () => {
        void genClient.discardPending();
      });
      genStatusBar.appendChild(discardBtn);
    }

    if (uiState.phase === "ERROR" && uiState.partial && editor.getEdges().length > 0) {
      const retryIllusBtn = document.createElement("button");
      retryIllusBtn.type = "button";
      retryIllusBtn.className = "is-primary";
      retryIllusBtn.textContent = "線画のみ再試行";
      retryIllusBtn.setAttribute("aria-label", "星座名とモチーフを保持して線画のみ再試行");
      retryIllusBtn.addEventListener("click", () => {
        void genClient.startGeneration(
          editor.getEdges(),
          skyScene.starField.starVecMap,
          uiState.partial
        );
      });
      genStatusBar.appendChild(retryIllusBtn);
    }

    if (isErr) {
      const closeErrBtn = document.createElement("button");
      closeErrBtn.type = "button";
      closeErrBtn.textContent = "閉じる";
      closeErrBtn.setAttribute("aria-label", "エラー通知を閉じる");
      closeErrBtn.addEventListener("click", () => {
        genClient.resetToIdle();
      });
      genStatusBar.appendChild(closeErrBtn);
    }

    refreshEditorUI();
  }

  genClient = new GenerationClient(
    idbStore,
    (uiState) => renderGenerationStatus(uiState),
    async (record) => {
      editor.clearAfterGeneration();
      editorParentShareId = null;
      refreshEditorUI();
      savedRecords = await repo.list();
      skyScene.upsertConstellation(record, true, isReducedMotion());
      overlapCandidates = [];
      overlapIndex = 0;
      selectConstellation(record.id);
      showToast(`「${record.name}」が生まれました`);
    }
  );

  function refreshEditorUI(): void {
    const edges = editor.getEdges();
    const mode = editor.getMode();
    const busy = genClient.isBusy();

    skyScene.setEditingEdges(edges);
    skyScene.setStartStar(editor.getStartStarId());
    if (mode === "connect") {
      skyScene.setHoverEditingEdge(null);
    }

    connectModeBtn.classList.toggle("is-active", mode === "connect");
    deleteModeBtn.classList.toggle("is-active", mode === "delete");
    undoBtn.disabled = busy || !editor.canUndo();
    resetBtn.disabled = busy || (edges.length === 0 && editor.getStartStarId() === null);
    generateBtn.disabled = busy || edges.length === 0;
    edgeCounter.textContent = `${edges.length} / ${MAX_EDGES}`;
  }

  function renderSelectedPanel(): void {
    const rec = savedRecords.find((r) => r.id === selectedConstellationId) ?? null;
    if (!rec) {
      selectedPanel.classList.add("hidden");
      overlapChip.classList.add("hidden");
      return;
    }

    selectedPanel.classList.remove("hidden");
    const typeLabel =
      rec.type === "canis_minor"
        ? "こいぬ座特例"
        : rec.type === "existing"
          ? "既存の星座"
          : "AI生成星座";
    const rotDeg = Math.round((rec.anchor.rotation * 180) / Math.PI);

    selectedPanel.innerHTML = "";
    const header = document.createElement("div");
    header.className = "panel-header";
    const title = document.createElement("h3");
    title.className = "panel-title";
    title.textContent = rec.name;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "×";
    closeBtn.setAttribute("aria-label", "選択パネルを閉じる");
    closeBtn.addEventListener("click", () => selectConstellation(null));
    header.append(title, closeBtn);

    const badge = document.createElement("span");
    badge.className = "type-badge";
    badge.textContent = typeLabel;

    const motif = document.createElement("p");
    motif.className = "panel-motif";
    motif.textContent = rec.motif;

    const scaleRow = document.createElement("div");
    scaleRow.className = "slider-row";
    const scaleLabel = document.createElement("div");
    scaleLabel.className = "slider-label";
    scaleLabel.innerHTML = `<span>拡大・縮小</span><span>${rec.anchor.scale.toFixed(2)}x</span>`;
    const scaleInput = document.createElement("input");
    scaleInput.type = "range";
    scaleInput.min = "0.25";
    scaleInput.max = "4.0";
    scaleInput.step = "0.05";
    scaleInput.value = String(rec.anchor.scale);
    scaleInput.setAttribute("aria-label", "星座絵の拡大縮小");
    scaleRow.append(scaleLabel, scaleInput);

    const rotRow = document.createElement("div");
    rotRow.className = "slider-row";
    const rotLabel = document.createElement("div");
    rotLabel.className = "slider-label";
    rotLabel.innerHTML = `<span>回転</span><span>${rotDeg}°</span>`;
    const rotInput = document.createElement("input");
    rotInput.type = "range";
    rotInput.min = "-180";
    rotInput.max = "179";
    rotInput.step = "1";
    rotInput.value = String(rotDeg);
    rotInput.setAttribute("aria-label", "星座絵の回転");
    rotRow.append(rotLabel, rotInput);

    const updateAnchorAdjust = async (nextScale: number, nextRotDeg: number) => {
      const target = savedRecords.find((r) => r.id === rec.id);
      if (!target) return;
      target.anchor = {
        ...target.anchor,
        scale: nextScale,
        rotation: normalizeAngleRad((nextRotDeg * Math.PI) / 180),
      };
      scaleLabel.lastElementChild!.textContent = `${target.anchor.scale.toFixed(2)}x`;
      rotLabel.lastElementChild!.textContent = `${nextRotDeg}°`;
      skyScene.upsertConstellation(target, false, isReducedMotion());
      await repo.update(target);
    };

    scaleInput.addEventListener("input", () => {
      void updateAnchorAdjust(Number(scaleInput.value), Number(rotInput.value));
    });
    rotInput.addEventListener("input", () => {
      void updateAnchorAdjust(Number(scaleInput.value), Number(rotInput.value));
    });

    const actions = document.createElement("div");
    actions.className = "panel-actions";

    const visBtn = document.createElement("button");
    visBtn.type = "button";
    visBtn.textContent = rec.visible ? "非表示にする" : "表示する";
    visBtn.setAttribute("aria-label", "星座の表示切り替え");
    visBtn.addEventListener("click", async () => {
      rec.visible = !rec.visible;
      await repo.update(rec);
      skyScene.upsertConstellation(rec);
      renderSelectedPanel();
      renderListDrawer();
    });

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "is-primary";
    exportBtn.textContent = "画像出力";
    exportBtn.setAttribute("aria-label", `${rec.name}の画像を出力`);
    exportBtn.addEventListener("click", () => {
      showExportModal({
        record: rec,
        stars,
        starVecMap: skyScene.starField.starVecMap,
        onToast: showToast,
      });
    });

    const shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.textContent = rec.share_state === "PUBLISHED" ? "共有中" : "共有";
    shareBtn.setAttribute("aria-label", `${rec.name}を共有URLで公開・管理`);
    shareBtn.addEventListener("click", () => {
      showShareModal({
        record: rec,
        stars,
        starVecMap: skyScene.starField.starVecMap,
        store: idbStore,
        repo,
        onUpdated: async () => {
          savedRecords = await repo.list();
          renderSelectedPanel();
          renderListDrawer();
        },
        onToast: showToast,
      });
    });

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "is-danger";
    delBtn.textContent = "削除";
    delBtn.setAttribute("aria-label", "この星座を削除");
    delBtn.addEventListener("click", () => {
      void deleteConstellationWithConfirm(rec);
    });

    actions.append(exportBtn, shareBtn, visBtn, delBtn);
    selectedPanel.append(header, badge, motif, scaleRow, rotRow, actions);

    if (overlapCandidates.length > 1) {
      overlapChip.classList.remove("hidden");
      overlapText.textContent = `${overlapIndex + 1} / ${overlapCandidates.length} ${rec.name}`;
    } else {
      overlapChip.classList.add("hidden");
    }
  }

  function renderListDrawer(): void {
    toggleListBtn.textContent = `一覧 (${savedRecords.length})`;
    toggleListBtn.classList.toggle("is-active", listOpen);
    listDrawer.classList.toggle("hidden", !listOpen);
    if (!listOpen) return;

    listDrawer.innerHTML = "";
    const header = document.createElement("div");
    header.className = "list-drawer-header";
    const h = document.createElement("h2");
    h.className = "list-drawer-title";
    h.textContent = `星座一覧 (${savedRecords.length})`;
    const headerBtns = document.createElement("div");
    headerBtns.className = "list-item-actions";
    const backupBtn = document.createElement("button");
    backupBtn.type = "button";
    backupBtn.textContent = "バックアップ";
    backupBtn.setAttribute("aria-label", "ローカルデータのバックアップを開く");
    backupBtn.addEventListener("click", () => {
      showBackupModal({
        repo,
        idbStore,
        catalog: { version: CATALOG_VERSION, starIds: new Set(skyScene.starField.starVecMap.keys()) },
        onConstellationsImported: async () => {
          savedRecords = await repo.list();
          for (const rec of savedRecords) {
            skyScene.upsertConstellation(rec, false, true);
          }
          renderListDrawer();
        },
        onToast: showToast,
      });
    });
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.textContent = "閉じる";
    closeBtn.setAttribute("aria-label", "星座一覧を閉じる");
    closeBtn.addEventListener("click", () => {
      listOpen = false;
      renderListDrawer();
    });
    headerBtns.append(backupBtn, closeBtn);
    header.append(h, headerBtns);

    const body = document.createElement("div");
    body.className = "list-drawer-body";

    if (savedRecords.length === 0) {
      const empty = document.createElement("p");
      empty.className = "list-empty";
      empty.textContent = "まだ星座がありません。恒星をタップして線で結び、「星座をつくる」を押してください。";
      body.appendChild(empty);
    } else {
      for (const rec of savedRecords) {
        const item = document.createElement("div");
        item.className = "list-item";
        item.classList.toggle("is-selected", rec.id === selectedConstellationId);

        const top = document.createElement("div");
        top.className = "list-item-top";
        const nameSpan = document.createElement("span");
        nameSpan.className = "list-item-name";
        nameSpan.textContent = rec.name;
        const visBtn = document.createElement("button");
        visBtn.type = "button";
        visBtn.textContent = rec.visible ? "表示中" : "非表示";
        visBtn.setAttribute("aria-label", `${rec.name}の表示を切り替え`);
        visBtn.addEventListener("click", async () => {
          rec.visible = !rec.visible;
          await repo.update(rec);
          skyScene.upsertConstellation(rec);
          renderSelectedPanel();
          renderListDrawer();
        });
        top.append(nameSpan, visBtn);

        const motifSpan = document.createElement("div");
        motifSpan.className = "list-item-motif";
        motifSpan.textContent = rec.motif;

        const actions = document.createElement("div");
        actions.className = "list-item-actions";

        const focusBtn = document.createElement("button");
        focusBtn.type = "button";
        focusBtn.textContent = "見る";
        focusBtn.setAttribute("aria-label", `${rec.name}を選択して視点移動`);
        focusBtn.addEventListener("click", () => {
          overlapCandidates = [];
          overlapIndex = 0;
          selectConstellation(rec.id);
          skyScene.focusOnConstellation(rec, isReducedMotion());
        });

        const exportItemBtn = document.createElement("button");
        exportItemBtn.type = "button";
        exportItemBtn.textContent = "画像出力";
        exportItemBtn.setAttribute("aria-label", `${rec.name}の画像を出力`);
        exportItemBtn.addEventListener("click", () => {
          showExportModal({
            record: rec,
            stars,
            starVecMap: skyScene.starField.starVecMap,
            onToast: showToast,
          });
        });

        const shareItemBtn = document.createElement("button");
        shareItemBtn.type = "button";
        shareItemBtn.textContent = rec.share_state === "PUBLISHED" ? "共有中" : "共有";
        shareItemBtn.setAttribute("aria-label", `${rec.name}を共有`);
        shareItemBtn.addEventListener("click", () => {
          showShareModal({
            record: rec,
            stars,
            starVecMap: skyScene.starField.starVecMap,
            store: idbStore,
            repo,
            onUpdated: async () => {
              savedRecords = await repo.list();
              renderSelectedPanel();
              renderListDrawer();
            },
            onToast: showToast,
          });
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "is-danger";
        delBtn.textContent = "削除";
        delBtn.setAttribute("aria-label", `${rec.name}を削除`);
        delBtn.addEventListener("click", () => {
          void deleteConstellationWithConfirm(rec);
        });

        actions.append(focusBtn, exportItemBtn, shareItemBtn, delBtn);
        item.append(top, motifSpan, actions);
        body.appendChild(item);
      }
    }

    listDrawer.append(header, body);
  }

  function selectConstellation(id: string | null): void {
    selectedConstellationId = id;
    if (id === null) {
      overlapCandidates = [];
      overlapIndex = 0;
    }
    skyScene.setSelectedConstellation(id);
    renderSelectedPanel();
    renderListDrawer();
  }

  async function deleteConstellationWithConfirm(rec: ConstellationRecord): Promise<void> {
    const ok = await showConfirmDialog(
      "星座の削除",
      `「${rec.name}」をローカルから削除しますか？この操作は取り消せません。`,
      "削除する"
    );
    if (!ok) return;
    await repo.delete(rec.id);
    skyScene.removeConstellation(rec.id);
    savedRecords = await repo.list();
    if (selectedConstellationId === rec.id) {
      selectConstellation(null);
    } else {
      renderListDrawer();
    }
    showToast(`「${rec.name}」を削除しました`);
  }

  // --- UI Event Listeners ---
  toggleLinesBtn.addEventListener("click", () => {
    showSavedLines = !showSavedLines;
    toggleLinesBtn.classList.toggle("is-active", showSavedLines);
    skyScene.setVisibilityOptions(showSavedLines, showIllustrations);
    labelsOverlay.setShowConstellationNames(showIllustrations || showSavedLines);
  });

  toggleIllusBtn.addEventListener("click", () => {
    showIllustrations = !showIllustrations;
    toggleIllusBtn.classList.toggle("is-active", showIllustrations);
    skyScene.setVisibilityOptions(showSavedLines, showIllustrations);
    labelsOverlay.setShowConstellationNames(showIllustrations || showSavedLines);
  });

  toggleStarsBtn.addEventListener("click", () => {
    showStarNames = !showStarNames;
    toggleStarsBtn.classList.toggle("is-active", showStarNames);
    labelsOverlay.setShowStarNames(showStarNames);
  });

  toggleListBtn.addEventListener("click", () => {
    listOpen = !listOpen;
    renderListDrawer();
  });

  connectModeBtn.addEventListener("click", () => {
    editor.setMode("connect");
    refreshEditorUI();
  });

  deleteModeBtn.addEventListener("click", () => {
    editor.setMode("delete");
    selectConstellation(null);
    refreshEditorUI();
  });

  undoBtn.addEventListener("click", () => {
    if (genClient.isBusy()) return;
    if (editor.undo()) {
      persistDraftAsync();
      refreshEditorUI();
    }
  });

  resetBtn.addEventListener("click", () => {
    if (genClient.isBusy()) return;
    editor.resetEdges();
    editorParentShareId = null;
    persistDraftAsync();
    refreshEditorUI();
  });

  overlapPrevBtn.addEventListener("click", () => {
    if (overlapCandidates.length <= 1) return;
    overlapIndex = (overlapIndex - 1 + overlapCandidates.length) % overlapCandidates.length;
    selectConstellation(overlapCandidates[overlapIndex]!.id);
  });

  overlapNextBtn.addEventListener("click", () => {
    if (overlapCandidates.length <= 1) return;
    overlapIndex = (overlapIndex + 1) % overlapCandidates.length;
    selectConstellation(overlapCandidates[overlapIndex]!.id);
  });

  generateBtn.addEventListener("click", async () => {
    if (genClient.isBusy()) return;
    const rawEdges = editor.getEdges();
    if (rawEdges.length === 0) return;

    const { stars: starIds, edges } = normalizeGraph(rawEdges);
    const match = constellationIndex.match(edges);
    if (match.kind === "empty") return;

    if (match.kind === "unknown") {
      await genClient.startGeneration(edges, skyScene.starField.starVecMap, null, editorParentShareId);
      return;
    }

    // Local deterministic constellations (Canis Minor 1-edge or existing constellation match)
    const nowIso = new Date().toISOString();
    const id = generateUlid();
    let record: ConstellationRecord;

    if (match.kind === "canis_minor") {
      const anchor = computeCanisArcAnchor(edges[0]!, skyScene.starField.starVecMap);
      record = {
        id,
        name: match.name,
        motif: match.motif,
        type: "canis_minor",
        stars: starIds,
        edges,
        illustration: match.illustration,
        anchor,
        visible: true,
        created_at: nowIso,
        parent_share_id: editorParentShareId,
        source_share_id: null,
        share_state: "PRIVATE",
        share_id: null,
        catalog_version: CATALOG_VERSION,
        schema_version: SCHEMA_VERSION,
      };
    } else {
      const entry = illustrationByKey.get(match.def.abbr);
      const anchor = entry?.anchor ?? computeAnchor(edges, skyScene.starField.starVecMap);
      const illustration = entry?.illustration ?? {
        format: "vector-path-v1" as const,
        paths: [{ commands: [["M", 128, 256], ["L", 384, 256]] }],
      };
      record = {
        id,
        name: match.def.name,
        motif: match.def.motif,
        type: "existing",
        stars: starIds,
        edges,
        illustration,
        anchor: structuredClone(anchor),
        visible: true,
        created_at: nowIso,
        parent_share_id: editorParentShareId,
        source_share_id: null,
        share_state: "PRIVATE",
        share_id: null,
        catalog_version: CATALOG_VERSION,
        schema_version: SCHEMA_VERSION,
      };
    }

    try {
      await repo.save(record);
      await idbStore.clearEditorDraft();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存に失敗しました", true);
      return;
    }

    editor.clearAfterGeneration();
    editorParentShareId = null;
    refreshEditorUI();
    savedRecords = await repo.list();
    skyScene.upsertConstellation(record, true, isReducedMotion());
    overlapCandidates = [];
    overlapIndex = 0;
    selectConstellation(record.id);
    showToast(`「${record.name}」を記録しました`);
  });

  // --- Canvas Pointer & Wheel Handling ---
  const activePointers = new Map<number, PointerTrack>();
  let hadMultiTouch = false;
  let lastPinchDist: number | null = null;

  const projectStarScreen = (star: StarRecord) => {
    const v = skyScene.starField.starVecMap.get(star.id);
    if (!v) return null;
    return skyScene.projectVec3ToScreen(v);
  };

  const getEditingEdgeSegments = (edge: Edge): ScreenSegment2D[] => {
    const va = skyScene.starField.starVecMap.get(edge[0]);
    const vb = skyScene.starField.starVecMap.get(edge[1]);
    if (!va || !vb) return [];
    const pts = sampleGreatCircleArc(va, vb);
    return skyScene.projectPolylineClippedToScreen(pts);
  };

  const getConstellationSegments = (rec: ConstellationRecord): ScreenSegment2D[] => {
    const segs: ScreenSegment2D[] = [];
    const group = skyScene.getConstellationGroup(rec.id);
    if (!group) return segs;
    for (const pl of visiblePolylines(group.edgePolylines, group.illusPolylines, showSavedLines, showIllustrations)) {
      segs.push(...skyScene.projectPolylineClippedToScreen(pl));
    }
    return segs;
  };

  const handleTapAt = (x: number, y: number, pointerType: string) => {
    if (viewingRecord !== null) {
      return;
    }
    const { starRadiusPx, lineDistPx } = getHitRadii(pointerType);
    const { width, height } = skyScene.getSizeCss();

    if (editor.getMode() === "delete") {
      if (genClient.isBusy()) return;
      const hitEdge = findNearestEditingEdge(
        x,
        y,
        lineDistPx,
        editor.getEdges(),
        getEditingEdgeSegments
      );
      if (hitEdge) {
        editor.deleteEdge(hitEdge);
        persistDraftAsync();
        refreshEditorUI();
      }
      return;
    }

    if (!genClient.isBusy()) {
      const hitStar = findNearestStar(
        x,
        y,
        starRadiusPx,
        width,
        height,
        stars,
        projectStarScreen
      );
      if (hitStar) {
        if (selectedConstellationId !== null) {
          selectConstellation(null);
        }
        const res = editor.selectStarForConnect(hitStar.id);
        if (res.action === "limit_reached") {
          showToast(`1星座の上限（${MAX_EDGES}本）に達しています`, true);
        } else if (res.action === "added_edge") {
          persistDraftAsync();
        }
        refreshEditorUI();
        return;
      }
    }

    if (editor.getStartStarId() === null) {
      const orderedFrontToBack = [...savedRecords].sort((a, b) => {
        if (a.id === selectedConstellationId && b.id !== selectedConstellationId) return -1;
        if (b.id === selectedConstellationId && a.id !== selectedConstellationId) return 1;
        if (a.created_at !== b.created_at) return a.created_at > b.created_at ? -1 : 1;
        return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
      });
      const hits = findHitConstellations(
        x,
        y,
        lineDistPx,
        orderedFrontToBack,
        getConstellationSegments
      );
      if (hits.length > 0) {
        overlapCandidates = hits;
        overlapIndex = 0;
        selectConstellation(hits[0]!.id);
        return;
      }
    }

    editor.clearSelection();
    selectConstellation(null);
    refreshEditorUI();
  };

  skyScene.canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    skyScene.canvas.setPointerCapture(e.pointerId);
    const rect = skyScene.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    activePointers.set(e.pointerId, {
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      maxDist: 0,
    });

    if (activePointers.size >= 2) {
      hadMultiTouch = true;
      const pts = Array.from(activePointers.values());
      lastPinchDist = Math.hypot(pts[1]!.lastX - pts[0]!.lastX, pts[1]!.lastY - pts[0]!.lastY);
    }
  });

  skyScene.canvas.addEventListener("pointermove", (e) => {
    const rect = skyScene.canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    const tracked = activePointers.get(e.pointerId);
    if (tracked) {
      const dx = x - tracked.lastX;
      const dy = y - tracked.lastY;
      const distFromStart = Math.hypot(x - tracked.startX, y - tracked.startY);
      if (distFromStart > tracked.maxDist) {
        tracked.maxDist = distFromStart;
      }
      tracked.lastX = x;
      tracked.lastY = y;

      if (activePointers.size === 2) {
        const pts = Array.from(activePointers.values());
        const dist = Math.hypot(pts[1]!.lastX - pts[0]!.lastX, pts[1]!.lastY - pts[0]!.lastY);
        if (lastPinchDist !== null && dist > 10) {
          skyScene.cameraCtrl.zoomByFactor(lastPinchDist / dist);
        }
        lastPinchDist = dist;
      } else if (activePointers.size === 1 && tracked.maxDist >= DRAG_THRESHOLD_PX) {
        skyScene.canvas.classList.add("is-dragging");
        skyScene.cameraCtrl.rotateByDrag(dx, dy);
      }
      return;
    }

    if (e.pointerType === "mouse") {
      if (viewingRecord !== null) {
        skyScene.setHoverStar(null);
        skyScene.setHoverEditingEdge(null);
        skyScene.canvas.classList.remove("is-hover-target");
        return;
      }
      const { starRadiusPx, lineDistPx } = getHitRadii("mouse");
      const { width, height } = skyScene.getSizeCss();
      if (editor.getMode() === "connect") {
        const hoverStar = findNearestStar(
          x,
          y,
          starRadiusPx,
          width,
          height,
          stars,
          projectStarScreen
        );
        skyScene.setHoverStar(hoverStar ? hoverStar.id : null);
        skyScene.setHoverEditingEdge(null);
        skyScene.canvas.classList.toggle("is-hover-target", hoverStar !== null);
      } else {
        skyScene.setHoverStar(null);
        const hoverEdge = findNearestEditingEdge(
          x,
          y,
          lineDistPx,
          editor.getEdges(),
          getEditingEdgeSegments
        );
        skyScene.setHoverEditingEdge(hoverEdge);
        skyScene.canvas.classList.toggle("is-hover-target", hoverEdge !== null);
      }
    }
  });

  const endPointer = (e: PointerEvent, cancelled: boolean) => {
    const tracked = activePointers.get(e.pointerId);
    activePointers.delete(e.pointerId);
    if (skyScene.canvas.hasPointerCapture(e.pointerId)) {
      skyScene.canvas.releasePointerCapture(e.pointerId);
    }

    if (activePointers.size < 2) {
      lastPinchDist = null;
    }
    if (activePointers.size === 0) {
      skyScene.canvas.classList.remove("is-dragging");
    }

    if (
      !cancelled &&
      tracked &&
      !hadMultiTouch &&
      tracked.maxDist < DRAG_THRESHOLD_PX
    ) {
      handleTapAt(tracked.lastX, tracked.lastY, tracked.pointerType);
    }

    if (activePointers.size === 0) {
      hadMultiTouch = false;
    }
  };

  skyScene.canvas.addEventListener("pointerup", (e) => endPointer(e, false));
  skyScene.canvas.addEventListener("pointercancel", (e) => endPointer(e, true));

  skyScene.canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      skyScene.cameraCtrl.zoomByWheel(e.deltaY);
    },
    { passive: false }
  );

  window.addEventListener("resize", () => {
    skyScene.resize();
  });

  skyScene.setOnFrame(() => {
    if (viewingRecord) {
      labelsOverlay.update(skyScene, [viewingRecord], viewingRecord.id, brightNamedStars);
    } else {
      labelsOverlay.update(skyScene, savedRecords, selectedConstellationId, brightNamedStars);
    }
  });

  function extractShareIdFromPath(pathname: string): string | null {
    const m = /^\/s\/([^/]+)$/.exec(pathname);
    if (!m) return null;
    const candidate = decodeURIComponent(m[1]!);
    return isValidBase64Url128(candidate) ? candidate : "";
  }

  function exitShareView(pushHomeUrl = false): void {
    if (viewingRecord) {
      skyScene.removeConstellation(viewingRecord.id);
    }
    viewingShare = null;
    viewingRecord = null;
    viewBar.classList.add("hidden");
    viewBar.innerHTML = "";
    editBar.classList.remove("hidden");
    toggleListBtn.classList.remove("hidden");

    for (const rec of savedRecords) {
      skyScene.upsertConstellation(rec, false, true);
    }
    skyScene.setSelectedConstellation(selectedConstellationId);
    renderSelectedPanel();
    refreshEditorUI();
    if (pushHomeUrl && window.location.pathname !== "/") {
      window.history.pushState(null, "", "/");
    }
  }

  function renderViewModeUi(): void {
    if (!viewingShare || !viewingRecord) return;
    const pub = viewingShare;
    const vRec = viewingRecord;

    editBar.classList.add("hidden");
    toggleListBtn.classList.add("hidden");
    listOpen = false;
    renderListDrawer();
    overlapChip.classList.add("hidden");

    selectedPanel.classList.remove("hidden");
    selectedPanel.innerHTML = "";
    const header = document.createElement("div");
    header.className = "panel-header";
    const h3 = document.createElement("h3");
    h3.className = "panel-title";
    h3.textContent = pub.name;
    header.appendChild(h3);

    const badge = document.createElement("span");
    badge.className = "type-badge";
    badge.textContent = pub.parent_share_id ? "共有星座（派生作品）" : "共有星座（閲覧モード）";

    const motifP = document.createElement("p");
    motifP.className = "panel-motif";
    motifP.textContent = pub.motif;
    selectedPanel.append(header, badge, motifP);

    viewBar.classList.remove("hidden");
    viewBar.innerHTML = "";

    const saveLocalBtn = document.createElement("button");
    saveLocalBtn.type = "button";
    saveLocalBtn.className = "is-primary";
    saveLocalBtn.textContent = "自分の星空に保存";
    saveLocalBtn.setAttribute("aria-label", "この共有星座を自分の星空へコピー保存");
    saveLocalBtn.addEventListener("click", async () => {
      const localRec: ConstellationRecord = {
        id: generateUlid(),
        name: pub.name,
        motif: pub.motif,
        type: pub.type,
        stars: [...pub.stars],
        edges: pub.edges.map((e) => [e[0], e[1]]),
        illustration: structuredClone(pub.illustration),
        anchor: structuredClone(pub.anchor),
        visible: true,
        created_at: new Date().toISOString(),
        parent_share_id: pub.parent_share_id,
        source_share_id: pub.share_id,
        share_state: "PRIVATE",
        share_id: null,
        catalog_version: pub.catalog_version,
        schema_version: pub.schema_version,
      };
      try {
        await repo.save(localRec);
        savedRecords = await repo.list();
        renderListDrawer();
        showToast(`「${pub.name}」を自分の星空に保存しました`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : "保存に失敗しました", true);
      }
    });

    const deriveBtn = document.createElement("button");
    deriveBtn.type = "button";
    deriveBtn.textContent = "この星座線を編集して作る";
    deriveBtn.setAttribute("aria-label", "この星座線をエディタへ複製して派生星座を作る");
    deriveBtn.addEventListener("click", async () => {
      if (genClient.isBusy()) {
        showToast("生成処理が完了してから星座線を読み込んでください", true);
        return;
      }
      if (editor.getEdges().length > 0) {
        const ok = await showConfirmDialog(
          "編集中の星座線を置き換え",
          "現在編集中の星座線と元に戻す履歴を、共有星座の線で置き換えます。よろしいですか？",
          "置き換える"
        );
        if (!ok || genClient.isBusy() || viewingShare?.share_id !== pub.share_id) return;
      }
      editor.loadEdges(pub.edges);
      editorParentShareId = pub.share_id;
      persistDraftAsync();
      const targetFocus = vRec;
      exitShareView(true);
      skyScene.focusOnConstellation(targetFocus, isReducedMotion());
      showToast("共有星座の線をエディタに読み込みました");
    });

    const exportViewBtn = document.createElement("button");
    exportViewBtn.type = "button";
    exportViewBtn.textContent = "画像出力";
    exportViewBtn.setAttribute("aria-label", "この共有星座を画像出力");
    exportViewBtn.addEventListener("click", () => {
      showExportModal({
        record: vRec,
        stars,
        starVecMap: skyScene.starField.starVecMap,
        onToast: showToast,
      });
    });

    const copyUrlBtn = document.createElement("button");
    copyUrlBtn.type = "button";
    copyUrlBtn.textContent = "URLをコピー";
    copyUrlBtn.setAttribute("aria-label", "この共有URLをコピー");
    copyUrlBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(`${window.location.origin}/s/${pub.share_id}`);
        showToast("共有URLをコピーしました");
      } catch {
        showToast("コピーに失敗しました", true);
      }
    });

    const reportBtn = document.createElement("button");
    reportBtn.type = "button";
    reportBtn.className = "is-danger";
    reportBtn.textContent = "通報";
    reportBtn.setAttribute("aria-label", "この共有星座を通報");
    reportBtn.addEventListener("click", () => {
      showReportModal(pub.share_id, idbStore, showToast);
    });

    const homeBtn = document.createElement("button");
    homeBtn.type = "button";
    homeBtn.textContent = "新しく星をつなぐ";
    homeBtn.setAttribute("aria-label", "通常モードへ戻る");
    homeBtn.addEventListener("click", () => exitShareView(true));

    viewBar.append(saveLocalBtn, deriveBtn, exportViewBtn, copyUrlBtn, reportBtn, homeBtn);
  }

  async function enterShareView(shareId: string): Promise<void> {
    if (!shareId) {
      showToast("無効な共有URLです", true);
      exitShareView(true);
      return;
    }
    const res = await fetchSharedConstellation(shareId);
    if (!res.ok) {
      showToast(res.message, true);
      exitShareView(true);
      return;
    }
    const pub = res.data;
    // Verify catalog compatibility & star resolution (spec 17.3: never silently substitute stars)
    if (
      pub.catalog_version !== CATALOG_VERSION ||
      pub.stars.some((sid) => !skyScene.starField.starVecMap.has(sid))
    ) {
      showToast("カタログ版が異なるか恒星データが一致しないため復元できません", true);
      exitShareView(true);
      return;
    }

    for (const rec of savedRecords) {
      skyScene.removeConstellation(rec.id);
    }
    if (viewingRecord) {
      skyScene.removeConstellation(viewingRecord.id);
    }

    viewingShare = pub;
    viewingRecord = {
      id: `share-${pub.share_id}`,
      name: pub.name,
      motif: pub.motif,
      type: pub.type,
      stars: [...pub.stars],
      edges: pub.edges.map((e) => [e[0], e[1]]),
      illustration: structuredClone(pub.illustration),
      anchor: structuredClone(pub.anchor),
      visible: true,
      created_at: pub.published_at,
      parent_share_id: pub.parent_share_id,
      source_share_id: pub.share_id,
      share_state: "PUBLISHED",
      share_id: pub.share_id,
      catalog_version: pub.catalog_version,
      schema_version: pub.schema_version,
    };

    skyScene.upsertConstellation(viewingRecord, false, true);
    skyScene.setSelectedConstellation(viewingRecord.id);
    skyScene.focusOnConstellation(viewingRecord, isReducedMotion());
    renderViewModeUi();
  }

  window.addEventListener("popstate", () => {
    const shareId = extractShareIdFromPath(window.location.pathname);
    if (shareId !== null) {
      void enterShareView(shareId);
    } else if (viewingRecord !== null) {
      exitShareView(false);
    }
  });

  // Restore saved constellations, editor draft, and any unresolved generation job from IndexedDB
  try {
    savedRecords = await repo.list();
    for (const rec of savedRecords) {
      skyScene.upsertConstellation(rec, false, true);
    }
    const draft = await idbStore.loadEditorDraft();
    if (draft && draft.edges.length > 0) {
      editor.loadEdges(draft.edges);
      editorParentShareId = draft.parent_share_id ?? null;
    }
    await genClient.resumeOnStartup();
  } catch (err) {
    showToast(err instanceof Error ? err.message : "ローカルデータの復元に失敗しました", true);
  }

  refreshEditorUI();
  renderListDrawer();

  const initialShareId = extractShareIdFromPath(window.location.pathname);
  if (initialShareId !== null) {
    await enterShareView(initialShareId);
  }

  skyScene.start();
}

void bootstrap();
