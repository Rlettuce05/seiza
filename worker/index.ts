import type { MessageBatch, ScheduledEvent } from "@cloudflare/workers-types";
import { handleDailyCleanup } from "./cron";
import type { GenerationQueueMessage, WorkerEnv } from "./env";
import {
  handleDeleteGeneration,
  handleGenerationQueueBatch,
  handleGetGeneration,
  handlePostGeneration,
} from "./generation-handlers";
import { jsonError } from "./http";
import {
  handleDeleteShare,
  handleGetShare,
  handleGetShareHtml,
  handleGetSharePreview,
  handlePostReport,
  handlePostShare,
} from "./share-handlers";

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    const { pathname } = url;

    if (pathname === "/api/generations" && request.method === "POST") {
      return handlePostGeneration(request, env);
    }

    const genMatch = /^\/api\/generations\/([^/]+)$/.exec(pathname);
    if (genMatch) {
      const jobId = decodeURIComponent(genMatch[1]!);
      if (request.method === "GET") {
        return handleGetGeneration(jobId, request, env);
      }
      if (request.method === "DELETE") {
        return handleDeleteGeneration(jobId, request, env);
      }
      return jsonError(405, "METHOD_NOT_ALLOWED", "許可されていないメソッドです");
    }

    if (pathname === "/api/shares" && request.method === "POST") {
      return handlePostShare(request, env);
    }

    const sharePreviewMatch = /^\/api\/shares\/([^/]+)\/preview\.png$/.exec(pathname);
    if (sharePreviewMatch) {
      const shareId = decodeURIComponent(sharePreviewMatch[1]!);
      if (request.method === "GET") {
        return handleGetSharePreview(shareId, env);
      }
      return jsonError(405, "METHOD_NOT_ALLOWED", "許可されていないメソッドです");
    }

    const shareReportMatch = /^\/api\/shares\/([^/]+)\/report$/.exec(pathname);
    if (shareReportMatch) {
      const shareId = decodeURIComponent(shareReportMatch[1]!);
      if (request.method === "POST") {
        return handlePostReport(shareId, request, env);
      }
      return jsonError(405, "METHOD_NOT_ALLOWED", "許可されていないメソッドです");
    }

    const shareMatch = /^\/api\/shares\/([^/]+)$/.exec(pathname);
    if (shareMatch) {
      const shareId = decodeURIComponent(shareMatch[1]!);
      if (request.method === "GET") {
        return handleGetShare(shareId, request, env);
      }
      if (request.method === "DELETE") {
        return handleDeleteShare(shareId, request, env);
      }
      return jsonError(405, "METHOD_NOT_ALLOWED", "許可されていないメソッドです");
    }

    const sharePageMatch = /^\/s\/([^/]+)$/.exec(pathname);
    if (sharePageMatch) {
      const shareId = decodeURIComponent(sharePageMatch[1]!);
      if (request.method === "GET") {
        return handleGetShareHtml(shareId, request, env);
      }
      return new Response("Method Not Allowed", { status: 405 });
    }

    if (pathname.startsWith("/api/")) {
      return jsonError(404, "NOT_FOUND", "APIエンドポイントが見つかりません");
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not Found", { status: 404 });
  },

  async queue(batch: MessageBatch<GenerationQueueMessage>, env: WorkerEnv): Promise<void> {
    await handleGenerationQueueBatch(batch, env);
  },

  async scheduled(_event: ScheduledEvent, env: WorkerEnv): Promise<void> {
    await handleDailyCleanup(env);
  },
};
