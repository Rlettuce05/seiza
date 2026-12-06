import { bytesToBase64, encodeCleanPng } from "../shared/png-encoder";
import { projectEdgesToLogicalSegments } from "../shared/projection";
import type { AnchorData, Edge, StarID, Vec3 } from "../shared/types";

const AI_INPUT_SIZE = 512;
const MAX_AI_INPUT_PNG_BYTES = 128 * 1024;

// 2-color palette: index 0 = #000000, index 1 = #FFFFFF
const BW_PALETTE = new Uint8Array([0, 0, 0, 255, 255, 255]);

/**
 * Render a 512x512 black-background / white-star / white-line input image (spec 6.2)
 * and encode it cleanly as a 2-color indexed PNG under 128 KiB.
 */
export async function renderAiInputPngBase64(
  edges: readonly Edge[],
  starVecMap: ReadonlyMap<StarID, Vec3>,
  anchor: AnchorData
): Promise<string> {
  const canvas = document.createElement("canvas");
  canvas.width = AI_INPUT_SIZE;
  canvas.height = AI_INPUT_SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas 2D コンテキストを取得できませんでした");
  }

  // Black background
  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, AI_INPUT_SIZE, AI_INPUT_SIZE);

  const projected = projectEdgesToLogicalSegments(edges, starVecMap, anchor);

  // Constellation edges: #FFFFFF, width 2px, round cap
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = 2;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  for (const seg of projected.segments) {
    ctx.moveTo(seg.x1, seg.y1);
    ctx.lineTo(seg.x2, seg.y2);
  }
  ctx.stroke();

  // Connected stars only: filled circle #FFFFFF, radius 4px
  ctx.fillStyle = "#FFFFFF";
  for (const s of projected.stars) {
    ctx.beginPath();
    ctx.arc(s.X, s.Y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  const rgba = ctx.getImageData(0, 0, AI_INPUT_SIZE, AI_INPUT_SIZE).data;
  const indices = new Uint8Array(AI_INPUT_SIZE * AI_INPUT_SIZE);
  for (let i = 0; i < indices.length; i++) {
    indices[i] = rgba[i * 4]! >= 128 ? 1 : 0;
  }

  const pngBytes = await encodeCleanPng({
    width: AI_INPUT_SIZE,
    height: AI_INPUT_SIZE,
    colorType: 3,
    pixels: indices,
    paletteRgb: BW_PALETTE,
  });

  if (pngBytes.byteLength > MAX_AI_INPUT_PNG_BYTES) {
    throw new Error(`入力PNGが 128 KiB 上限を超えました (${pngBytes.byteLength} bytes)`);
  }

  return bytesToBase64(pngBytes);
}
