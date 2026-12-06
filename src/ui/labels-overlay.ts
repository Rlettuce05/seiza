import type { ConstellationRecord, StarRecord } from "../shared/types";
import type { SkyScene } from "../sky/sky-scene";

interface RectBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function rectsOverlap(a: RectBox, b: RectBox): boolean {
  return !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom);
}

export class LabelsOverlay {
  private readonly container: HTMLDivElement;
  private readonly constellationLabelEls = new Map<string, HTMLDivElement>();
  private readonly starLabelEls = new Map<string, HTMLDivElement>();
  private showStarNames = false;
  private showConstellationNames = true;

  constructor(parent: HTMLElement) {
    this.container = document.createElement("div");
    this.container.className = "labels-layer";
    this.container.setAttribute("aria-hidden", "true");
    parent.appendChild(this.container);
  }

  setShowStarNames(show: boolean): void {
    this.showStarNames = show;
    if (!show) {
      for (const el of this.starLabelEls.values()) {
        el.classList.add("hidden");
      }
    }
  }

  setShowConstellationNames(show: boolean): void {
    this.showConstellationNames = show;
    if (!show) {
      for (const el of this.constellationLabelEls.values()) {
        el.classList.add("hidden");
      }
    }
  }

  update(
    scene: SkyScene,
    records: readonly ConstellationRecord[],
    selectedId: string | null,
    brightNamedStars: readonly StarRecord[]
  ): void {
    const { width, height } = scene.getSizeCss();
    const occupied: RectBox[] = [];

    // 1. Constellation name labels: selected first -> created_at DESC -> id DESC (spec 8.2)
    const activeIds = new Set<string>();
    const sorted = [...records].sort((a, b) => {
      if (a.id === selectedId && b.id !== selectedId) return -1;
      if (b.id === selectedId && a.id !== selectedId) return 1;
      if (a.created_at !== b.created_at) {
        return a.created_at > b.created_at ? -1 : 1;
      }
      return a.id > b.id ? -1 : a.id < b.id ? 1 : 0;
    });

    for (const rec of sorted) {
      activeIds.add(rec.id);
      let el = this.constellationLabelEls.get(rec.id);
      if (!el) {
        el = document.createElement("div");
        el.className = "sky-label sky-label--constellation";
        this.container.appendChild(el);
        this.constellationLabelEls.set(rec.id, el);
      }

      if (!this.showConstellationNames || !rec.visible) {
        el.classList.add("hidden");
        continue;
      }

      el.textContent = rec.name;
      el.classList.toggle("is-selected", rec.id === selectedId);

      const pt = scene.projectVec3ToScreen(rec.anchor.center);
      if (!pt || pt.x < 12 || pt.x > width - 12 || pt.y < 16 || pt.y > height - 16) {
        el.classList.add("hidden");
        continue;
      }

      const estW = Math.max(48, rec.name.length * 13 + 18);
      const estH = 24;
      const box: RectBox = {
        left: pt.x - estW / 2,
        right: pt.x + estW / 2,
        top: pt.y - estH - 6,
        bottom: pt.y - 6,
      };

      const isSelected = rec.id === selectedId;
      const collides = !isSelected && occupied.some((o) => rectsOverlap(o, box));
      if (collides) {
        el.classList.add("hidden");
        continue;
      }

      occupied.push(box);
      el.style.left = `${Math.round(pt.x)}px`;
      el.style.top = `${Math.round(pt.y)}px`;
      el.classList.remove("hidden");
    }

    for (const [id, el] of this.constellationLabelEls.entries()) {
      if (!activeIds.has(id)) {
        el.remove();
        this.constellationLabelEls.delete(id);
      }
    }

    // 2. Named bright stars
    if (!this.showStarNames) return;

    for (const star of brightNamedStars) {
      let el = this.starLabelEls.get(star.id);
      if (!el) {
        el = document.createElement("div");
        el.className = "sky-label sky-label--star";
        el.textContent = star.name ?? "";
        this.container.appendChild(el);
        this.starLabelEls.set(star.id, el);
      }

      const vec = scene.starField.starVecMap.get(star.id);
      if (!vec) {
        el.classList.add("hidden");
        continue;
      }
      const pt = scene.projectVec3ToScreen(vec);
      if (!pt || pt.x < 10 || pt.x > width - 40 || pt.y < 14 || pt.y > height - 20) {
        el.classList.add("hidden");
        continue;
      }

      const labelText = star.name ?? "";
      const estW = labelText.length * 7 + 8;
      const estH = 16;
      const box: RectBox = {
        left: pt.x + 4,
        right: pt.x + 4 + estW,
        top: pt.y - estH,
        bottom: pt.y,
      };
      if (occupied.some((o) => rectsOverlap(o, box))) {
        el.classList.add("hidden");
        continue;
      }

      occupied.push(box);
      el.style.left = `${Math.round(pt.x)}px`;
      el.style.top = `${Math.round(pt.y)}px`;
      el.classList.remove("hidden");
    }
  }
}
