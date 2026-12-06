import type { AiModels, AiTextGenerationInput } from "@cloudflare/workers-types";
import { parseJsonStrict } from "../src/shared/canonical-json";
import type { RetryContext, StructuredGraphInput } from "../src/shared/generation-input";
import type { GenerationOutput, VectorCommand, VectorPath } from "../src/shared/types";
import {
  extractPartialNameMotif,
  stripSingleJsonFence,
  validateGenerationOutput,
} from "../src/shared/vector-validator";
import type { WorkerEnv } from "./env";

const SYSTEM_PROMPT = `あなたは星空の線画から新しい星座を想像する天文図イラストレーターです。
入力された画像（512x512の黒背景に白点と白線で描かれた星座線）と頂点・辺の座標データを見て、自由にモチーフを連想し、日本語の星座名・短いモチーフ説明・単色ベクター線画（vector-path-v1）をJSONのみで出力してください。

ルール：
1. 正解はありません。動物、植物、道具、建物、架空の生物、自然現象、抽象概念など自由に連想してください。
2. 星座名（name）は必ず「○○座」の形式で2〜40文字にしてください。
3. モチーフ（motif）は1〜120文字の簡潔な日本語フレーズにしてください（神話や長文解説は不要）。
4. 線画（illustration）は 0〜512 の整数座標系で、入力された星の位置や全体の構図に大まかに沿うように描いてください。ただし入力の星座線そのものをなぞるだけではいけません。
5. 描画命令は "M"（移動、2整数）、"L"（直線、2整数）、"Q"（二次ベジェ曲線、4整数）、"Z"（パスを閉じる、0引数）のみを使用してください。三次ベジェ "C" は仕様上使用しないでください。
6. パス数は 4〜16 本（最大24本）、全命令数の合計は 80 個以下（最大128個）を目安とし、少ない線でも何が描かれているか一目で分かるクリーンな輪郭線にしてください。
7. 各パスは必ず ["M", x, y] で始まり、途中に "M" を含めず、"Z" を使う場合はパスの末尾のみに置いてください。
8. JSON以外のテキスト、Markdownのコードブロック記号、説明文、SVGタグは一切出力しないでください。`;

const GEMMA_MODEL = "@cf/google/gemma-4-26b-a4b-it";

export interface StoredJobInputPayload {
  image_png_base64: string;
  graph: StructuredGraphInput;
  retry_context: RetryContext | null;
}

export type InferenceOutcome =
  | { ok: true; result: GenerationOutput }
  | {
      ok: false;
      errorCode: "INVALID_OUTPUT" | "MODEL_UNAVAILABLE";
      partial: RetryContext | null;
    };

function buildUserPrompt(graph: StructuredGraphInput, retryContext: RetryContext | null): string {
  const graphJson = JSON.stringify(graph);
  if (retryContext) {
    const contextJson = JSON.stringify({
      name: retryContext.name,
      motif: retryContext.motif,
    });
    return (
      `以下の星座線データと添付画像から、指定された星座名とモチーフにふさわしいベクター線画を描き直してください。` +
      `name と motif は変更せず、下記の指定値をそのまま使用してください。\n` +
      `指定コンテキスト(JSON): ${contextJson}\n` +
      `星座線データ(JSON): ${graphJson}`
    );
  }
  return `以下の星座線データと添付画像から、新しい星座を1つ創作してください。\n${graphJson}`;
}

function clampInt(v: number): number {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 512 ? 512 : r;
}

function buildMockAiRawOutput(
  graph: StructuredGraphInput,
  retryContext: RetryContext | null
): string {
  const presets: Array<{ name: string; motif: string }> = [
    { name: "夜風の帆船座", motif: "静かな夜の星海を渡る小さな帆船" },
    { name: "星時計の鳥座", motif: "翼を広げて時を告げる幻想の鳥" },
    { name: "銀のランタン座", motif: "夜空を照らす星明かりのランタン" },
    { name: "眠るきつね座", motif: "体を丸めて眠っている狐" },
  ];
  const preset = presets[graph.total_edges % presets.length]!;
  const name = retryContext?.name ?? preset.name;
  const motif = retryContext?.motif ?? preset.motif;

  let minX = 1;
  let maxX = 0;
  let minY = 1;
  let maxY = 0;
  for (const s of graph.stars) {
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.y < minY) minY = s.y;
    if (s.y > maxY) maxY = s.y;
  }
  const cx = clampInt(((minX + maxX) / 2) * 512);
  const cy = clampInt(((minY + maxY) / 2) * 512);
  const rx = Math.max(40, Math.min(180, Math.round(((maxX - minX) * 512) * 0.6)));
  const ry = Math.max(40, Math.min(180, Math.round(((maxY - minY) * 512) * 0.6)));

  const paths: VectorPath[] = [
    {
      commands: [
        ["M", cx, clampInt(cy - ry)],
        ["Q", clampInt(cx + rx), clampInt(cy - ry * 0.5), clampInt(cx + rx), cy],
        ["Q", clampInt(cx + rx), clampInt(cy + ry * 0.5), cx, clampInt(cy + ry)],
        ["Q", clampInt(cx - rx), clampInt(cy + ry * 0.5), clampInt(cx - rx), cy],
        ["Q", clampInt(cx - rx), clampInt(cy - ry * 0.5), cx, clampInt(cy - ry)],
        ["Z"],
      ],
    },
    {
      commands: [
        ["M", clampInt(cx - rx * 0.6), cy],
        ["Q", cx, clampInt(cy - ry * 0.45), clampInt(cx + rx * 0.6), cy],
      ],
    },
    {
      commands: [
        ["M", cx, clampInt(cy - ry * 0.45)],
        ["L", cx, clampInt(cy + ry * 0.45)],
      ],
    },
  ];

  const pts = graph.stars.slice(0, 6);
  if (pts.length >= 2) {
    const cmds: VectorCommand[] = [["M", clampInt(pts[0]!.x * 512), clampInt(pts[0]!.y * 512)]];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i - 1]!;
      const c = pts[i]!;
      const x1 = clampInt(p.x * 512);
      const y1 = clampInt(p.y * 512);
      const x2 = clampInt(c.x * 512);
      const y2 = clampInt(c.y * 512);
      if (x1 === x2 && y1 === y2) continue;
      cmds.push(["Q", clampInt((x1 + x2) / 2 + (y2 - y1) * 0.2), clampInt((y1 + y2) / 2 - (x2 - x1) * 0.2), x2, y2]);
    }
    if (cmds.length >= 2) {
      paths.push({ commands: cmds });
    }
  }

  return JSON.stringify({
    name,
    motif,
    illustration: {
      format: "vector-path-v1",
      paths,
    },
  });
}

function extractTextFromAiResponse(resp: unknown): string | null {
  if (typeof resp === "string") return resp;
  if (typeof resp !== "object" || resp === null) return null;
  const r = resp as Record<string, unknown>;
  if (typeof r.response === "string") return r.response;
  if (Array.isArray(r.choices) && r.choices.length > 0) {
    const first = r.choices[0] as Record<string, unknown> | undefined;
    const msg = first?.message as Record<string, unknown> | undefined;
    if (typeof msg?.content === "string") return msg.content;
  }
  return null;
}

export function parseAndValidateAiText(
  rawText: string,
  retryContext: RetryContext | null
): InferenceOutcome {
  const stripped = stripSingleJsonFence(rawText);
  const parsedRes = parseJsonStrict(stripped);
  if (!parsedRes.ok) {
    return {
      ok: false,
      errorCode: "INVALID_OUTPUT",
      partial: retryContext,
    };
  }

  let candidate: unknown = parsedRes.value;
  if (
    retryContext &&
    typeof candidate === "object" &&
    candidate !== null &&
    !Array.isArray(candidate)
  ) {
    const obj = candidate as Record<string, unknown>;
    const allowedKeys = Object.keys(obj).every(
      (k) => k === "name" || k === "motif" || k === "illustration"
    );
    if (allowedKeys) {
      candidate = {
        name: retryContext.name,
        motif: retryContext.motif,
        illustration: obj.illustration,
      };
    }
  }

  const validated = validateGenerationOutput(candidate);
  if (validated.ok && validated.value) {
    return { ok: true, result: validated.value };
  }

  const partial = retryContext ?? extractPartialNameMotif(parsedRes.value);
  return {
    ok: false,
    errorCode: "INVALID_OUTPUT",
    partial,
  };
}

export async function runAiConstellationInference(
  payload: StoredJobInputPayload,
  env: WorkerEnv
): Promise<InferenceOutcome> {
  if (env.LOCAL_MOCK_AI === "true") {
    const mockRaw = buildMockAiRawOutput(payload.graph, payload.retry_context);
    return parseAndValidateAiText(mockRaw, payload.retry_context);
  }

  if (!env.AI) {
    return {
      ok: false,
      errorCode: "MODEL_UNAVAILABLE",
      partial: payload.retry_context,
    };
  }

  const userPrompt = buildUserPrompt(payload.graph, payload.retry_context);
  const dataUrl = `data:image/png;base64,${payload.image_png_base64}`;

  try {
    const rawResp = await env.AI.run(GEMMA_MODEL as keyof AiModels, {
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            { type: "text", text: userPrompt },
            { type: "image_url", image_url: { url: dataUrl } },
          ],
        },
      ],
      temperature: 0.7,
      top_p: 0.95,
      max_completion_tokens: 4096,
      stream: false,
    } as AiTextGenerationInput);

    const text = extractTextFromAiResponse(rawResp);
    if (!text) {
      return {
        ok: false,
        errorCode: "INVALID_OUTPUT",
        partial: payload.retry_context,
      };
    }
    return parseAndValidateAiText(text, payload.retry_context);
  } catch {
    return {
      ok: false,
      errorCode: "MODEL_UNAVAILABLE",
      partial: payload.retry_context,
    };
  }
}
