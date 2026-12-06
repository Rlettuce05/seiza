import * as THREE from "three";
import {
  buildIllustrationPolylines,
  sampleGreatCircleArc,
} from "../shared/projection";
import type {
  ConstellationRecord,
  Edge,
  StarID,
  StarRecord,
  Vec3,
} from "../shared/types";
import { calculateFocusFov, SkyCameraController } from "./camera-controller";
import { createRibbonMesh, type RibbonMeshHandle } from "./ribbon-lines";
import { createStarField, type StarFieldData } from "./star-field";

export const COLORS = {
  background: 0x080f20,
  editingLine: 0xa8c8ff,
  savedLine: 0x94b7e8,
  illustration: 0xe8d8a8,
  hoverLine: 0xf28b82,
  flash: 0xffffff,
} as const;

export interface ProjectedStarScreen {
  star: StarRecord;
  x: number;
  y: number;
}

export interface ConstellationRenderGroup {
  record: ConstellationRecord;
  lineMesh: RibbonMeshHandle;
  illusMesh: RibbonMeshHandle;
  edgePolylines: Vec3[][];
  illusPolylines: Vec3[][];
  anchorScreenCenter: Vec3;
  flashUntilMs: number;
  fadeStartMs: number;
  fadeDurationMs: number;
}

export interface SkySceneOptions {
  container: HTMLElement;
  stars: StarRecord[];
}

export class SkyScene {
  readonly canvas: HTMLCanvasElement;
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly cameraCtrl: SkyCameraController;
  readonly starField: StarFieldData;

  private readonly editingLines: RibbonMeshHandle;
  private readonly hoverEditingLine: RibbonMeshHandle;
  private readonly startRingMesh: THREE.Mesh;
  private readonly hoverStarRingMesh: THREE.Mesh;
  private readonly constellationGroups = new Map<string, ConstellationRenderGroup>();

  private widthCss = 1280;
  private heightCss = 720;
  private pixelRatio = 1;
  private showSavedLines = true;
  private showIllustrations = true;
  private selectedConstellationId: string | null = null;
  private animFrameId: number | null = null;
  private onFrameCallback: ((nowMs: number) => void) | null = null;

  constructor(opts: SkySceneOptions) {
    this.canvas = document.createElement("canvas");
    this.canvas.className = "sky-canvas";
    this.canvas.setAttribute("aria-label", "星空キャンバス");
    opts.container.appendChild(this.canvas);

    const gl2 = this.canvas.getContext("webgl2", {
      antialias: true,
      alpha: false,
      powerPreference: "high-performance",
    });
    if (!gl2) {
      this.canvas.remove();
      throw new WebGL2UnsupportedError(
        "お使いのブラウザまたは端末は WebGL 2 に対応していないため、星空を表示できません"
      );
    }

    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      context: gl2,
      antialias: true,
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setClearColor(COLORS.background, 1);

    this.scene = new THREE.Scene();
    this.cameraCtrl = new SkyCameraController(1280 / 720);

    this.starField = createStarField(opts.stars, this.pixelRatio);
    this.scene.add(this.starField.points);

    this.editingLines = createRibbonMesh(COLORS.editingLine, 0.95, 2.0, 50);
    this.hoverEditingLine = createRibbonMesh(COLORS.hoverLine, 0.98, 3.0, 60);
    this.scene.add(this.editingLines.mesh);
    this.scene.add(this.hoverEditingLine.mesh);

    this.startRingMesh = this.createScreenRing(COLORS.illustration, 0.95, 62);
    this.hoverStarRingMesh = this.createScreenRing(COLORS.editingLine, 0.85, 61);
    this.scene.add(this.startRingMesh);
    this.scene.add(this.hoverStarRingMesh);

    this.resize();
  }

  private createScreenRing(colorHex: number, opacity: number, renderOrder: number): THREE.Mesh {
    const segs = 32;
    const positions = new Float32Array((segs + 1) * 3);
    const geom = new THREE.RingGeometry(0.75, 1.0, segs);
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    void positions;
    const mesh = new THREE.Mesh(geom, mat);
    mesh.renderOrder = renderOrder;
    mesh.visible = false;
    mesh.frustumCulled = false;
    return mesh;
  }

  resize(): void {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.widthCss = Math.max(1, Math.round(rect?.width ?? window.innerWidth));
    this.heightCss = Math.max(1, Math.round(rect?.height ?? window.innerHeight));
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, 2);

    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.widthCss, this.heightCss, false);
    this.cameraCtrl.setViewportSize(this.widthCss, this.heightCss);

    this.starField.material.uniforms.uPixelRatio!.value = this.pixelRatio;
    this.editingLines.setResolution(this.widthCss, this.heightCss);
    this.hoverEditingLine.setResolution(this.widthCss, this.heightCss);
    for (const g of this.constellationGroups.values()) {
      g.lineMesh.setResolution(this.widthCss, this.heightCss);
      g.illusMesh.setResolution(this.widthCss, this.heightCss);
    }
  }

  getSizeCss(): { width: number; height: number } {
    return { width: this.widthCss, height: this.heightCss };
  }

  setOnFrame(cb: (nowMs: number) => void): void {
    this.onFrameCallback = cb;
  }

  start(): void {
    if (this.animFrameId !== null) return;
    const loop = (nowMs: number) => {
      this.cameraCtrl.update(nowMs);
      this.updateConstellationAnimations(nowMs);
      this.updateRingScales();
      if (this.onFrameCallback) {
        this.onFrameCallback(nowMs);
      }
      this.renderer.render(this.scene, this.cameraCtrl.camera);
      this.animFrameId = requestAnimationFrame(loop);
    };
    this.animFrameId = requestAnimationFrame(loop);
  }

  stop(): void {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  setEditingEdges(edges: readonly Edge[]): void {
    const polylines: Vec3[][] = [];
    for (const [u, v] of edges) {
      const va = this.starField.starVecMap.get(u);
      const vb = this.starField.starVecMap.get(v);
      if (!va || !vb) continue;
      const pts = sampleGreatCircleArc(va, vb);
      if (pts.length >= 2) {
        polylines.push(pts);
      }
    }
    this.editingLines.setPolylines(polylines);
  }

  setHoverEditingEdge(edge: Edge | null): void {
    if (!edge) {
      this.hoverEditingLine.setPolylines([]);
      return;
    }
    const va = this.starField.starVecMap.get(edge[0]);
    const vb = this.starField.starVecMap.get(edge[1]);
    if (!va || !vb) {
      this.hoverEditingLine.setPolylines([]);
      return;
    }
    const pts = sampleGreatCircleArc(va, vb);
    this.hoverEditingLine.setPolylines(pts.length >= 2 ? [pts] : []);
  }

  setStartStar(starId: StarID | null): void {
    this.positionRing(this.startRingMesh, starId);
  }

  setHoverStar(starId: StarID | null): void {
    this.positionRing(this.hoverStarRingMesh, starId);
  }

  private positionRing(mesh: THREE.Mesh, starId: StarID | null): void {
    if (!starId) {
      mesh.visible = false;
      mesh.userData.starId = null;
      return;
    }
    const v = this.starField.starVecMap.get(starId);
    if (!v) {
      mesh.visible = false;
      mesh.userData.starId = null;
      return;
    }
    mesh.userData.starId = starId;
    mesh.position.set(v[0], v[1], v[2]);
    mesh.visible = true;
  }

  private updateRingScales(): void {
    const fovRad = (this.cameraCtrl.getFov() * Math.PI) / 180;
    // Size ring to ~14 CSS px radius on screen
    const pxRadius = 13;
    const worldRadius = (pxRadius / (this.heightCss * 0.5)) * Math.tan(fovRad * 0.5);

    for (const ring of [this.startRingMesh, this.hoverStarRingMesh]) {
      if (!ring.visible) continue;
      ring.quaternion.copy(this.cameraCtrl.camera.quaternion);
      ring.scale.setScalar(worldRadius);
    }
  }

  setVisibilityOptions(showLines: boolean, showIllus: boolean): void {
    this.showSavedLines = showLines;
    this.showIllustrations = showIllus;
    this.refreshConstellationStyles();
  }

  setSelectedConstellation(id: string | null): void {
    this.selectedConstellationId = id;
    this.refreshConstellationStyles();
  }

  upsertConstellation(record: ConstellationRecord, animateReveal = false, reducedMotion = false): void {
    const existing = this.constellationGroups.get(record.id);
    const edgePolylines: Vec3[][] = [];
    for (const [u, v] of record.edges) {
      const va = this.starField.starVecMap.get(u);
      const vb = this.starField.starVecMap.get(v);
      if (!va || !vb) continue;
      const pts = sampleGreatCircleArc(va, vb);
      if (pts.length >= 2) edgePolylines.push(pts);
    }
    const flattened = buildIllustrationPolylines(record.illustration, record.anchor);

    if (existing) {
      existing.record = record;
      existing.edgePolylines = edgePolylines;
      existing.illusPolylines = flattened.polylines;
      existing.anchorScreenCenter = record.anchor.center;
      existing.lineMesh.setPolylines(edgePolylines);
      existing.illusMesh.setPolylines(flattened.polylines);
    } else {
      const illusMesh = createRibbonMesh(COLORS.illustration, 0.8, 1.5, 10);
      const lineMesh = createRibbonMesh(COLORS.savedLine, 0.85, 1.5, 30);
      illusMesh.setResolution(this.widthCss, this.heightCss);
      lineMesh.setResolution(this.widthCss, this.heightCss);
      illusMesh.setPolylines(flattened.polylines);
      lineMesh.setPolylines(edgePolylines);

      this.scene.add(illusMesh.mesh);
      this.scene.add(lineMesh.mesh);

      const now = performance.now();
      const doAnim = animateReveal && !reducedMotion;
      this.constellationGroups.set(record.id, {
        record,
        lineMesh,
        illusMesh,
        edgePolylines,
        illusPolylines: flattened.polylines,
        anchorScreenCenter: record.anchor.center,
        flashUntilMs: doAnim ? now + 300 : 0,
        fadeStartMs: doAnim ? now : 0,
        fadeDurationMs: doAnim ? 600 : 0,
      });
    }
    this.refreshConstellationStyles();
  }

  removeConstellation(id: string): void {
    const grp = this.constellationGroups.get(id);
    if (!grp) return;
    this.scene.remove(grp.lineMesh.mesh);
    this.scene.remove(grp.illusMesh.mesh);
    grp.lineMesh.dispose();
    grp.illusMesh.dispose();
    this.constellationGroups.delete(id);
  }

  getConstellationGroups(): IterableIterator<ConstellationRenderGroup> {
    return this.constellationGroups.values();
  }

  getConstellationGroup(id: string): ConstellationRenderGroup | undefined {
    return this.constellationGroups.get(id);
  }

  focusOnConstellation(record: ConstellationRecord, reducedMotion: boolean): void {
    const group = this.constellationGroups.get(record.id);
    const points = group ? [...group.edgePolylines.flat(), ...group.illusPolylines.flat()] : [];
    const targetFovDeg = calculateFocusFov(record.anchor.center, points, this.widthCss / this.heightCss);
    this.cameraCtrl.focusOn(record.anchor.center, targetFovDeg, reducedMotion);
  }

  private updateConstellationAnimations(nowMs: number): void {
    for (const grp of this.constellationGroups.values()) {
      if (grp.flashUntilMs > 0 || grp.fadeDurationMs > 0) {
        const isSelected = grp.record.id === this.selectedConstellationId;
        const hasSelection = this.selectedConstellationId !== null;

        // Line flash (300ms)
        if (grp.flashUntilMs > 0) {
          if (nowMs < grp.flashUntilMs) {
            const p = (grp.flashUntilMs - nowMs) / 300;
            const flashColor = new THREE.Color(COLORS.savedLine).lerp(
              new THREE.Color(COLORS.flash),
              p
            );
            grp.lineMesh.setStyle(flashColor.getHex(), isSelected ? 1.0 : 0.9, isSelected ? 2.0 : 1.5);
          } else {
            grp.flashUntilMs = 0;
            this.applyGroupStyle(grp);
          }
        }

        // Illustration fade-in (0.0 -> 0.90 over 600ms)
        if (grp.fadeDurationMs > 0) {
          const t = Math.min(1, Math.max(0, (nowMs - grp.fadeStartMs) / grp.fadeDurationMs));
          const targetOp = isSelected ? 0.9 : hasSelection ? 0.4 : 0.8;
          grp.illusMesh.setStyle(COLORS.illustration, targetOp * t, 1.5);
          if (t >= 1) {
            grp.fadeDurationMs = 0;
            this.applyGroupStyle(grp);
          }
        }
      }
    }
  }

  private refreshConstellationStyles(): void {
    // Sort order for draw priority: created_at ASC, id ASC; selected promoted to front (spec 8.2)
    const groups = Array.from(this.constellationGroups.values()).sort((a, b) => {
      if (a.record.created_at !== b.record.created_at) {
        return a.record.created_at < b.record.created_at ? -1 : 1;
      }
      return a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0;
    });

    let orderIdx = 0;
    for (const grp of groups) {
      const isSelected = grp.record.id === this.selectedConstellationId;
      grp.illusMesh.mesh.renderOrder = isSelected ? 15 : 10 + orderIdx * 0.001;
      grp.lineMesh.mesh.renderOrder = isSelected ? 35 : 30 + orderIdx * 0.001;
      orderIdx++;
      this.applyGroupStyle(grp);
    }
  }

  private applyGroupStyle(grp: ConstellationRenderGroup): void {
    const visible = grp.record.visible;
    const isSelected = grp.record.id === this.selectedConstellationId;
    const hasSelection = this.selectedConstellationId !== null;

    grp.lineMesh.mesh.visible = visible && this.showSavedLines && grp.edgePolylines.length > 0;
    grp.illusMesh.mesh.visible =
      visible && this.showIllustrations && grp.illusPolylines.length > 0;

    if (grp.flashUntilMs === 0) {
      const lineOp = isSelected ? 1.0 : hasSelection ? 0.45 : 0.85;
      grp.lineMesh.setStyle(COLORS.savedLine, lineOp, isSelected ? 2.0 : 1.5);
    }
    if (grp.fadeDurationMs === 0) {
      const illusOp = isSelected ? 0.9 : hasSelection ? 0.4 : 0.8;
      grp.illusMesh.setStyle(COLORS.illustration, illusOp, 1.5);
    }
  }

  /**
   * Project a unit sphere direction to CSS pixel coordinates, returning null if behind near plane.
   */
  projectVec3ToScreen(v: Vec3): { x: number; y: number } | null {
    const cam = this.cameraCtrl.camera;
    const vec = new THREE.Vector3(v[0], v[1], v[2]);
    vec.applyMatrix4(cam.matrixWorldInverse);
    if (vec.z >= -cam.near) return null;
    vec.applyMatrix4(cam.projectionMatrix);
    if (Math.abs(vec.x) > 1.2 || Math.abs(vec.y) > 1.2) {
      // Allow slightly outside viewport for label edge anchoring if needed, caller checks bounds
    }
    const x = (vec.x * 0.5 + 0.5) * this.widthCss;
    const y = (-vec.y * 0.5 + 0.5) * this.heightCss;
    return { x, y };
  }

  /**
   * Project a 3D polyline into 2D screen-space segments clipped in view space against camera near plane.
   */
  projectPolylineClippedToScreen(
    pts: readonly Vec3[]
  ): Array<{ x1: number; y1: number; x2: number; y2: number }> {
    const cam = this.cameraCtrl.camera;
    const invWorld = cam.matrixWorldInverse;
    const proj = cam.projectionMatrix;
    const zNear = -cam.near;
    const segments: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];

    const tmpA = new THREE.Vector3();
    const tmpB = new THREE.Vector3();

    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i]!;
      const p1 = pts[i + 1]!;
      tmpA.set(p0[0], p0[1], p0[2]).applyMatrix4(invWorld);
      tmpB.set(p1[0], p1[1], p1[2]).applyMatrix4(invWorld);

      if (tmpA.z >= zNear && tmpB.z >= zNear) {
        continue;
      }
      if (tmpA.z >= zNear) {
        const t = (zNear - tmpA.z) / (tmpB.z - tmpA.z);
        tmpA.lerp(tmpB, t);
      } else if (tmpB.z >= zNear) {
        const t = (zNear - tmpB.z) / (tmpA.z - tmpB.z);
        tmpB.lerp(tmpA, t);
      }

      tmpA.applyMatrix4(proj);
      tmpB.applyMatrix4(proj);

      // Liang-Barsky clip in NDC [-1.05, 1.05] to ignore wildly off-screen segments
      const clipped = clipNdcSegment(tmpA.x, tmpA.y, tmpB.x, tmpB.y, 1.05);
      if (!clipped) continue;

      segments.push({
        x1: (clipped[0] * 0.5 + 0.5) * this.widthCss,
        y1: (-clipped[1] * 0.5 + 0.5) * this.heightCss,
        x2: (clipped[2] * 0.5 + 0.5) * this.widthCss,
        y2: (-clipped[3] * 0.5 + 0.5) * this.heightCss,
      });
    }
    return segments;
  }

  dispose(): void {
    this.stop();
    this.editingLines.dispose();
    this.hoverEditingLine.dispose();
    for (const grp of this.constellationGroups.values()) {
      grp.lineMesh.dispose();
      grp.illusMesh.dispose();
    }
    this.constellationGroups.clear();
    this.renderer.dispose();
    this.canvas.remove();
  }
}

function clipNdcSegment(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  limit: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  const checks: Array<[number, number]> = [
    [-dx, x0 + limit],
    [dx, limit - x0],
    [-dy, y0 + limit],
    [dy, limit - y0],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
    } else {
      const r = q / p;
      if (p < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

export class WebGL2UnsupportedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebGL2UnsupportedError";
  }
}
