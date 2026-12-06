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
