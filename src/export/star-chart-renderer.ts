import { encodeOgpPngUnder256KiB, type OgpEncodeResult } from "../shared/png-quantizer";
import {
  buildIllustrationPolylines,
  clamp,
  dot3,
  projectDirectionToLogical,
  projectEdgesToLogicalSegments,
  sampleGreatCircleArc,
} from "../shared/projection";
import type {
  ConstellationRecord,
  StarID,
  StarRecord,
  Vec3,
} from "../shared/types";
import { buildShareUrl, formatRaDec } from "./share-text";

export type ExportFormat = "card" | "before_after" | "portrait" | "ogp";

export interface ExportOptions {
  format: ExportFormat;
  illustrationOpacity: number; // 0..1
  showLines: boolean;
  showStarNames: boolean;
  showCoordinates: boolean;
  origin: string;
}

export interface ChartViewport {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  isEquirectangular: boolean;
}

export interface FrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ATTRIBUTION_TEXT = "HYG v4.1 / David Nash; Stellarium contributors (CC BY-SA 4.0)";
const FONT_STACK = `"Hiragino Kaku Gothic ProN", "Yu Gothic UI", "Meiryo", system-ui, sans-serif`;

function starRgbFromBV(bv: number): string {
  const c = clamp(bv, -0.3, 2.0);
  const stops: Array<[number, [number, number, number]]> = [
    [-0.3, [168, 200, 255]], // #A8C8FF
    [0.0, [226, 235, 255]],  // #E2EBFF
    [0.65, [255, 244, 224]], // #FFF4E0
    [1.5, [255, 193, 138]],  // #FFC18A
    [2.0, [255, 155, 112]],  // #FF9B70
  ];
  for (let i = 0; i < stops.length - 1; i++) {
    const [x0, c0] = stops[i]!;
    const [x1, c1] = stops[i + 1]!;
    if (c <= x1) {
      const t = (c - x0) / (x1 - x0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * t);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * t);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * t);
      return `rgb(${r}, ${g}, ${b})`;
    }
  }
  return "rgb(255, 155, 112)";
}

/**
 * Recompute chart logical bounds to encompass all constellation arcs and transformed illustration points (spec 9.2).
 */
export function computeExportChartViewport(
  record: ConstellationRecord,
  starVecMap: ReadonlyMap<StarID, Vec3>
): ChartViewport {
  if (record.anchor.projection === "equirectangular") {
    return {
      minX: 0,
      maxX: 512,
      minY: 128,
      maxY: 384,
      isEquirectangular: true,
    };
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  const includeVec = (p: Vec3) => {
    const pt = projectDirectionToLogical(p, record.anchor);
    if (!Number.isFinite(pt.X) || !Number.isFinite(pt.Y)) return;
    if (pt.X < minX) minX = pt.X;
    if (pt.X > maxX) maxX = pt.X;
    if (pt.Y < minY) minY = pt.Y;
    if (pt.Y > maxY) maxY = pt.Y;
  };

  for (const [u, v] of record.edges) {
    const va = starVecMap.get(u);
    const vb = starVecMap.get(v);
    if (!va || !vb) continue;
    for (const p of sampleGreatCircleArc(va, vb)) {
      includeVec(p);
    }
  }

  const flattened = buildIllustrationPolylines(record.illustration, record.anchor);
  for (const pl of flattened.polylines) {
    for (const p of pl) {
      includeVec(p);
    }
  }

  if (!Number.isFinite(minX)) {
    return { minX: 0, maxX: 512, minY: 0, maxY: 512, isEquirectangular: false };
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const span = Math.max(maxX - minX, maxY - minY, 64);
  const padded = span / 0.8;
  return {
    minX: cx - padded / 2,
    maxX: cx + padded / 2,
    minY: cy - padded / 2,
    maxY: cy + padded / 2,
    isEquirectangular: false,
  };
}

function mapLogicalToPane(
  X: number,
  Y: number,
  vp: ChartViewport,
  frame: FrameRect
): { x: number; y: number } {
  const x = frame.x + ((X - vp.minX) / (vp.maxX - vp.minX)) * frame.w;
  const y = frame.y + ((Y - vp.minY) / (vp.maxY - vp.minY)) * frame.h;
  return { x, y };
}

function fitChartFrame(container: FrameRect, isEquirectangular: boolean): FrameRect {
  if (!isEquirectangular) {
    const side = Math.min(container.w, container.h);
    return {
      x: container.x + (container.w - side) / 2,
      y: container.y + (container.h - side) / 2,
      w: side,
      h: side,
    };
  }
  // 2:1 frame for equirectangular full-sky view
  let w = container.w;
  let h = w / 2;
  if (h > container.h) {
    h = container.h;
    w = h * 2;
  }
  return {
    x: container.x + (container.w - w) / 2,
    y: container.y + (container.h - h) / 2,
    w,
    h,
  };
}

function drawStarChartPane(
  ctx: CanvasRenderingContext2D,
  frame: FrameRect,
  vp: ChartViewport,
  record: ConstellationRecord,
  stars: readonly StarRecord[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  opts: ExportOptions,
  showIllustration: boolean,
  shortSideScale: number
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(frame.x, frame.y, frame.w, frame.h);
  ctx.clip();

  // Pane background & subtle border
  ctx.fillStyle = "#080F20";
  ctx.fillRect(frame.x, frame.y, frame.w, frame.h);

  const starScale = Math.max(0.6, frame.w / 880);
  const edgeSetStars = new Set<StarID>(record.stars);

  // 1. Constellation illustration (under stars, spec 8.6)
  if (showIllustration && opts.illustrationOpacity > 0) {
    const flattened = buildIllustrationPolylines(record.illustration, record.anchor);
    ctx.save();
    ctx.strokeStyle = "#E8D8A8";
    ctx.globalAlpha = clamp(opts.illustrationOpacity, 0, 1);
    ctx.lineWidth = Math.max(1, 1.5 * shortSideScale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const pl of flattened.polylines) {
      if (pl.length < 2) continue;
      for (let i = 0; i < pl.length - 1; i++) {
        const l0 = projectDirectionToLogical(pl[i]!, record.anchor);
        const l1 = projectDirectionToLogical(pl[i + 1]!, record.anchor);
        if (vp.isEquirectangular && Math.abs(l1.X - l0.X) > 256) {
          continue; // Do not bridge across +/-pi seam
        }
        const p0 = mapLogicalToPane(l0.X, l0.Y, vp, frame);
        const p1 = mapLogicalToPane(l1.X, l1.Y, vp, frame);
        ctx.moveTo(p0.x, p0.y);
        ctx.lineTo(p1.x, p1.y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // 2. Stars inside viewport
  const placedLabels: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
  const labelCandidates: Array<{ x: number; y: number; name: string; mag: number }> = [];

  for (let i = 0; i < stars.length; i++) {
    const star = stars[i]!;
    const v = starVecMap.get(star.id);
    if (!v) continue;

    // Exclude near-antipodal blowup on AEQD
    if (record.anchor.projection === "aeqd" && dot3(v, record.anchor.center) < -0.96) {
      continue;
    }

    const logical = projectDirectionToLogical(v, record.anchor);
    if (
      logical.X < vp.minX ||
      logical.X > vp.maxX ||
      logical.Y < vp.minY ||
      logical.Y > vp.maxY
    ) {
      continue;
    }

    const pos = mapLogicalToPane(logical.X, logical.Y, vp, frame);
    const sCss = clamp(1.2 + 0.55 * (6.5 - star.magnitude), 1.2, 6.0);
    const radius = Math.max(0.8, (sCss * 0.55) * starScale);
    const flux = Math.pow(10, -0.4 * (star.magnitude - 1.5));
    const alpha = clamp((flux / (1 + flux)) * 0.85 + 0.15, 0.2, 1.0);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = starRgbFromBV(star.color_index);
    ctx.beginPath();
    ctx.arc(pos.x, pos.y, radius, 0, Math.PI * 2);
    ctx.fill();

    // Subtle glow on connected stars
    if (edgeSetStars.has(star.id)) {
      ctx.globalAlpha = Math.min(1, alpha * 0.45);
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, radius * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    if (opts.showStarNames && star.name && star.magnitude <= 2.8) {
      labelCandidates.push({ x: pos.x, y: pos.y, name: star.name, mag: star.magnitude });
    }
  }

  // 3. Constellation lines
  if (opts.showLines) {
    const projected = projectEdgesToLogicalSegments(record.edges, starVecMap, record.anchor);
    ctx.save();
    ctx.strokeStyle = "#94B7E8";
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = Math.max(1, 2.0 * shortSideScale);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (const seg of projected.segments) {
      const p0 = mapLogicalToPane(seg.x1, seg.y1, vp, frame);
      const p1 = mapLogicalToPane(seg.x2, seg.y2, vp, frame);
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Optional bright star names (sorted brightest first)
  if (opts.showStarNames && labelCandidates.length > 0) {
    labelCandidates.sort((a, b) => a.mag - b.mag);
    const fontSize = Math.max(11, Math.round(13 * starScale));
    ctx.font = `${fontSize}px ${FONT_STACK}`;
    ctx.fillStyle = "#B5C1D2";
    ctx.textBaseline = "bottom";
    for (const c of labelCandidates) {
      const w = ctx.measureText(c.name).width;
      const box = {
        x1: c.x + 5,
        y1: c.y - fontSize - 2,
        x2: c.x + 5 + w + 4,
        y2: c.y - 2,
      };
      if (box.x2 > frame.x + frame.w - 4 || box.y1 < frame.y + 4) continue;
      const overlaps = placedLabels.some(
        (b) => !(box.x2 < b.x1 || box.x1 > b.x2 || box.y2 < b.y1 || box.y1 > b.y2)
      );
      if (overlaps) continue;
      placedLabels.push(box);
      ctx.fillText(c.name, box.x1, c.y - 3);
    }
  }

  ctx.restore();

  // Subtle frame outline
  ctx.save();
  ctx.strokeStyle = "rgba(232, 216, 168, 0.25)";
  ctx.lineWidth = 1;
  ctx.strokeRect(frame.x + 0.5, frame.y + 0.5, frame.w - 1, frame.h - 1);
  ctx.restore();
}

export function getExportDimensions(format: ExportFormat): { width: number; height: number } {
  switch (format) {
    case "card":
      return { width: 1200, height: 1200 };
    case "before_after":
      return { width: 1600, height: 900 };
    case "portrait":
      return { width: 1080, height: 1920 };
    case "ogp":
      return { width: 1200, height: 630 };
  }
}

export function renderConstellationExportCanvas(
  record: ConstellationRecord,
  stars: readonly StarRecord[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  opts: ExportOptions,
  targetSize?: { width: number; height: number }
): HTMLCanvasElement {
  const baseDims = getExportDimensions(opts.format);
  const width = targetSize?.width ?? baseDims.width;
  const height = targetSize?.height ?? baseDims.height;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D コンテキストを取得できませんでした");
  }

  // Background #080F20 and subtle outer frame
  ctx.fillStyle = "#080F20";
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = "rgba(232, 216, 168, 0.35)";
  ctx.lineWidth = 1;
  ctx.strokeRect(0.5, 0.5, width - 1, height - 1);

  const shortSideScale = Math.min(width, height) / 1200;
  const vp = computeExportChartViewport(record, starVecMap);
  const shareUrl = buildShareUrl(record, opts.origin);
  const creditsUrl = `${opts.origin.replace(/\/+$/, "")}/credits/index.html`;
  const subText = opts.showCoordinates
    ? `${record.motif} ｜ ${formatRaDec(record.anchor.center)}`
    : record.motif;

  if (opts.format === "card") {
    // Upper header y: 0..160
    ctx.textAlign = "center";
    ctx.fillStyle = "#F3F0E8";
    ctx.font = `700 48px ${FONT_STACK}`;
    ctx.fillText(record.name, width / 2, 78, width - 120);

    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 22px ${FONT_STACK}`;
    ctx.fillText(subText, width / 2, 124, width - 120);

    // Center chart area x: 160..1040, y: 160..1040 (880x880 or 880x440)
    const chartFrame = fitChartFrame({ x: 160, y: 160, w: 880, h: 880 }, vp.isEquirectangular);
    drawStarChartPane(ctx, chartFrame, vp, record, stars, starVecMap, opts, true, shortSideScale);

    // Footer y: 1040..1200
    ctx.textAlign = "left";
    ctx.fillStyle = "#F3F0E8";
    ctx.font = `600 20px ${FONT_STACK}`;
    ctx.fillText("星むすび / Hoshimusubi", 48, 1104);
    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillText(`${shareUrl}  ${creditsUrl}`, 48, 1138, 560);

    ctx.textAlign = "right";
    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 14px ${FONT_STACK}`; // >= 14px (spec 9.2)
    ctx.fillText(ATTRIBUTION_TEXT, width - 48, 1138);
  } else if (opts.format === "before_after") {
    // Left pane x: 0..800 (Before), Right pane x: 800..1600 (After)
    const leftFrame = fitChartFrame({ x: 40, y: 84, w: 720, h: 720 }, vp.isEquirectangular);
    const rightFrame = fitChartFrame({ x: 840, y: 84, w: 720, h: 720 }, vp.isEquirectangular);

    ctx.textAlign = "center";
    ctx.fillStyle = "#B5C1D2";
    ctx.font = `600 24px ${FONT_STACK}`;
    ctx.fillText("Before", 400, 56);

    ctx.fillStyle = "#E8D8A8";
    ctx.fillText(`After — ${record.name}`, 1200, 56, 720);

    drawStarChartPane(ctx, leftFrame, vp, record, stars, starVecMap, opts, false, shortSideScale);
    drawStarChartPane(ctx, rightFrame, vp, record, stars, starVecMap, opts, true, shortSideScale);

    // Footer
    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillText(`星むすび / Hoshimusubi ｜ ${shareUrl} ｜ ${creditsUrl}`, width / 2, 846, width - 120);
    ctx.font = `400 14px ${FONT_STACK}`;
    ctx.fillText(ATTRIBUTION_TEXT, width / 2, 874, width - 120);
  } else if (opts.format === "portrait") {
    // 1080 x 1920 vertical wallpaper / stories
    ctx.textAlign = "center";
    ctx.fillStyle = "#F3F0E8";
    ctx.font = `700 54px ${FONT_STACK}`;
    ctx.fillText(record.name, width / 2, 240, width - 120);

    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 24px ${FONT_STACK}`;
    ctx.fillText(record.motif, width / 2, 300, width - 120);
    if (opts.showCoordinates) {
      ctx.font = `400 20px ${FONT_STACK}`;
      ctx.fillText(formatRaDec(record.anchor.center), width / 2, 344, width - 120);
    }

    const chartFrame = fitChartFrame({ x: 80, y: 440, w: 920, h: 920 }, vp.isEquirectangular);
    drawStarChartPane(ctx, chartFrame, vp, record, stars, starVecMap, opts, true, shortSideScale);

    ctx.fillStyle = "#F3F0E8";
    ctx.font = `600 24px ${FONT_STACK}`;
    ctx.fillText("星むすび / Hoshimusubi", width / 2, 1680);
    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 18px ${FONT_STACK}`;
    ctx.fillText(`${shareUrl} ｜ ${creditsUrl}`, width / 2, 1720, width - 120);
    ctx.font = `400 14px ${FONT_STACK}`;
    ctx.fillText(ATTRIBUTION_TEXT, width / 2, 1760, width - 120);
  } else {
    // OGP (1200x630, 960x504, 800x420)
    const sx = width / 1200;
    const sy = height / 630;
    const pad = Math.round(40 * sx);
    const chartBoxSize = Math.round(520 * sy);
    const chartFrame = fitChartFrame(
      { x: pad, y: Math.round((height - chartBoxSize) / 2), w: chartBoxSize, h: chartBoxSize },
      vp.isEquirectangular
    );
    drawStarChartPane(ctx, chartFrame, vp, record, stars, starVecMap, opts, true, shortSideScale);

    const textX = chartFrame.x + chartFrame.w + Math.round(44 * sx);
    const textW = width - textX - pad;

    ctx.textAlign = "left";
    ctx.fillStyle = "#E8D8A8";
    ctx.font = `600 ${Math.max(16, Math.round(20 * sy))}px ${FONT_STACK}`;
    ctx.fillText("星むすび / Hoshimusubi", textX, Math.round(140 * sy), textW);

    ctx.fillStyle = "#F3F0E8";
    ctx.font = `700 ${Math.max(28, Math.round(44 * sy))}px ${FONT_STACK}`;
    ctx.fillText(record.name, textX, Math.round(230 * sy), textW);

    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 ${Math.max(16, Math.round(22 * sy))}px ${FONT_STACK}`;
    ctx.fillText(record.motif, textX, Math.round(290 * sy), textW);

    if (opts.showCoordinates) {
      ctx.font = `400 ${Math.max(14, Math.round(17 * sy))}px ${FONT_STACK}`;
      ctx.fillText(formatRaDec(record.anchor.center), textX, Math.round(335 * sy), textW);
    }

    ctx.fillStyle = "#B5C1D2";
    ctx.font = `400 14px ${FONT_STACK}`; // Always >= 14px (spec 9.2)
    ctx.fillText(`詳細: ${creditsUrl}`, textX, height - Math.round(70 * sy), textW);
    ctx.fillText(ATTRIBUTION_TEXT, textX, height - Math.round(42 * sy), textW);
  }

  return canvas;
}

export async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error("PNGの生成に失敗しました"));
        return;
      }
      resolve(blob);
    }, "image/png");
  });
}

export async function renderOgpPngForConstellation(
  record: ConstellationRecord,
  stars: readonly StarRecord[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  origin: string
): Promise<OgpEncodeResult> {
  return encodeOgpPngUnder256KiB((width, height) => {
    const canvas = renderConstellationExportCanvas(
      record,
      stars,
      starVecMap,
      {
        format: "ogp",
        illustrationOpacity: 0.85,
        showLines: true,
        showStarNames: false,
        showCoordinates: false,
        origin,
      },
      { width, height }
    );
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D コンテキストを取得できませんでした");
    const imgData = ctx.getImageData(0, 0, width, height);
    return {
      width,
      height,
      rgba: imgData.data,
    };
  });
}
