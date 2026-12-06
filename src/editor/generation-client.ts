import {
  buildStructuredGraphInput,
  type GenerationCreateResponse,
  type GenerationJobResponse,
  type RetryContext,
} from "../shared/generation-input";
import { normalizeGraph } from "../shared/graph";
import {
  generateBase64Url128,
  generateBase64Url256,
  jobIdToLocalUlid,
} from "../shared/ids";
import { computeAnchor } from "../shared/projection";
import {
  CATALOG_VERSION,
  SCHEMA_VERSION,
  type ApiError,
  type ConstellationRecord,
  type Edge,
  type StarID,
  type Vec3,
} from "../shared/types";
import {
  ActiveGenerationConflictError,
  GENERATION_ACTIVE_KEY,
  type GenerationPendingRecord,
  type IndexedDBStore,
} from "../storage/indexeddb";
import { acquireTurnstileToken } from "../ui/turnstile";
import { renderAiInputPngBase64 } from "./ai-input-renderer";

export type ClientGenerationPhase =
  | "IDLE"
  | "SUBMITTING"
  | "QUEUED"
  | "INTERPRETING"
  | "RECHECK"
  | "ERROR"
  | "QUOTA_EXHAUSTED";

export interface GenerationUiState {
  phase: ClientGenerationPhase;
  message: string;
  partial: RetryContext | null;
  retryAfterSeconds: number | null;
  canCancel: boolean;
  canRecheck: boolean;
  canDiscard: boolean;
}

const POLL_FAST_MS = 2000;
const POLL_SLOW_MS = 5000;
const POLL_FAST_WINDOW_MS = 30_000;
const POLL_UI_TIMEOUT_MS = 120_000;
const MIN_RESEND_INTERVAL_MS = 5000;
const MAX_RESEND_AGE_MS = 300_000;

export class GenerationClient {
  private state: GenerationUiState = {
    phase: "IDLE",
    message: "",
    partial: null,
    retryAfterSeconds: null,
    canCancel: false,
    canRecheck: false,
    canDiscard: false,
  };
  private pollTimer: number | null = null;
  private pollStartedAtMs = 0;
  private activeRequestInFlight = false;
  private activeJobId: string | null = null;

  constructor(
    private readonly store: IndexedDBStore,
    private readonly onStateChange: (state: GenerationUiState) => void,
    private readonly onCompleted: (record: ConstellationRecord) => Promise<void>
  ) {
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        this.stopPollingTimer();
      } else if (this.state.phase === "QUEUED" || this.state.phase === "INTERPRETING") {
        void this.pollOnceAndSchedule();
      }
    });
  }

  getState(): GenerationUiState {
    return this.state;
  }

  isBusy(): boolean {
    return (
      this.state.phase === "SUBMITTING" ||
      this.state.phase === "QUEUED" ||
      this.state.phase === "INTERPRETING" ||
      this.state.phase === "RECHECK"
    );
  }

  private setState(next: GenerationUiState): void {
    this.state = next;
    this.onStateChange(next);
  }

  private stopPollingTimer(): void {
    if (this.pollTimer !== null) {
      window.clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async isCurrentPending(pending: GenerationPendingRecord): Promise<boolean> {
    if (this.activeJobId !== pending.job_id) return false;
    const current = await this.store.getGenerationPending();
    if (current?.job_id === pending.job_id) return true;
    if (this.activeJobId === pending.job_id) this.resetToIdle();
    return false;
  }

  async resumeOnStartup(): Promise<void> {
    const pending = await this.store.getGenerationPending();
    if (!pending) return;
    this.activeJobId = pending.job_id;

    this.pollStartedAtMs = Date.now();
    if (pending.accepted_by_server && !pending.needs_enqueue_retry) {
      this.setState({
        phase: "QUEUED",
        message: "前回の生成ジョブを確認中…",
        partial: null,
        retryAfterSeconds: null,
        canCancel: true,
        canRecheck: false,
        canDiscard: false,
      });
      await this.pollOnceAndSchedule();
    } else {
      this.setState({
        phase: "RECHECK",
        message: "未完了の生成要求があります。状態を再確認するか破棄できます。",
        partial: null,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
    }
  }

  async startGeneration(
    rawEdges: readonly Edge[],
    starVecMap: ReadonlyMap<StarID, Vec3>,
    retryContext: RetryContext | null = null,
    parentShareId: string | null = null
  ): Promise<void> {
    if (this.isBusy()) return;

    const { stars, edges } = normalizeGraph(rawEdges);
    const anchor = computeAnchor(edges, starVecMap);

    this.setState({
      phase: "SUBMITTING",
      message: retryContext ? "線画の再試行を準備中…" : "AI生成を準備中…",
      partial: retryContext,
      retryAfterSeconds: null,
      canCancel: false,
      canRecheck: false,
      canDiscard: false,
    });

    let imagePngBase64: string;
    try {
      imagePngBase64 = await renderAiInputPngBase64(edges, starVecMap, anchor);
    } catch (err) {
      this.setState({
        phase: "ERROR",
        message: err instanceof Error ? err.message : "入力画像の生成に失敗しました",
        partial: retryContext,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: false,
        canDiscard: false,
      });
      return;
    }

    const graph = buildStructuredGraphInput(edges, starVecMap, anchor);
    const clientId = await this.store.getOrCreateClientId(generateBase64Url128);
    const jobId = generateBase64Url128();
    const jobToken = generateBase64Url256();
    const idempotencyKey = generateBase64Url128();
    const localId = jobIdToLocalUlid(jobId);

    const pending: GenerationPendingRecord = {
      key: GENERATION_ACTIVE_KEY,
      job_id: jobId,
      job_token: jobToken,
      idempotency_key: idempotencyKey,
      client_id: clientId,
      local_id: localId,
      stars,
      edges,
      anchor,
      image_png_base64: imagePngBase64,
      graph,
      retry_context: retryContext,
      parent_share_id: parentShareId,
      created_at_ms: Date.now(),
      last_submit_ms: null,
      accepted_by_server: false,
      server_expires_at: null,
    };

    try {
      await this.store.acquireGenerationPending(pending);
      this.activeJobId = pending.job_id;
    } catch (err) {
      if (err instanceof ActiveGenerationConflictError) {
        this.activeJobId = (await this.store.getGenerationPending())?.job_id ?? null;
        this.setState({
          phase: "RECHECK",
          message: "別タブまたは前回の未完了ジョブがあります。状態を再確認してください。",
          partial: null,
          retryAfterSeconds: null,
          canCancel: false,
          canRecheck: true,
          canDiscard: true,
        });
        return;
      }
      this.setState({
        phase: "ERROR",
        message: "ローカルの送信準備保存に失敗しました",
        partial: retryContext,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: false,
        canDiscard: false,
      });
      return;
    }

    let turnstileToken: string;
    try {
      turnstileToken = await acquireTurnstileToken("generate");
    } catch (err) {
      await this.store.clearGenerationPending(pending.job_id);
      this.setState({
        phase: "ERROR",
        message: err instanceof Error ? err.message : "Bot対策確認がキャンセルされました",
        partial: retryContext,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: false,
        canDiscard: false,
      });
      return;
    }

    await this.submitPending(pending, turnstileToken);
  }

  private async submitPending(
    pending: GenerationPendingRecord,
    turnstileToken: string
  ): Promise<void> {
    if (Date.now() - pending.created_at_ms >= MAX_RESEND_AGE_MS) {
      if (!(await this.store.clearGenerationPending(pending.job_id))) {
        if (this.activeJobId === pending.job_id) this.resetToIdle();
        return;
      }
      this.activeJobId = null;
      this.setState({
        phase: "ERROR",
        message: "生成要求の有効期限が切れました。再度お試しください。",
        partial: pending.retry_context,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: false,
        canDiscard: false,
      });
      return;
    }
    if (
      pending.last_submit_ms !== null &&
      Date.now() - pending.last_submit_ms < MIN_RESEND_INTERVAL_MS
    ) {
      this.setState({
        phase: "RECHECK",
        message: "少し時間をおいて再確認してください（5秒間隔）",
        partial: pending.retry_context,
        retryAfterSeconds: 5,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
      return;
    }

    pending.last_submit_ms = Date.now();
    if (!(await this.store.updateGenerationPending(pending, "SUBMITTING"))) {
      if (this.activeJobId === pending.job_id) this.resetToIdle();
      return;
    }

    this.setState({
      phase: "SUBMITTING",
      message: "生成リクエストを送信中…",
      partial: pending.retry_context,
      retryAfterSeconds: null,
      canCancel: false,
      canRecheck: false,
      canDiscard: false,
    });

    try {
      const payload: Record<string, unknown> = {
        job_id: pending.job_id,
        client_id: pending.client_id,
        turnstile_token: turnstileToken,
        image_png_base64: pending.image_png_base64,
        graph: pending.graph,
      };
      if (pending.retry_context) {
        payload.retry_context = pending.retry_context;
      }

      const res = await fetch("/api/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${pending.job_token}`,
          "Idempotency-Key": pending.idempotency_key,
        },
        body: JSON.stringify(payload),
      });

      if (!(await this.isCurrentPending(pending))) return;

      if (res.status === 202) {
        const data = (await res.json()) as GenerationCreateResponse;
        pending.accepted_by_server = true;
        pending.needs_enqueue_retry = false;
        pending.server_expires_at = data.expires_at;
        if (!(await this.store.updateGenerationPending(pending, data.status))) {
          if (this.activeJobId === pending.job_id) this.resetToIdle();
          return;
        }
        this.pollStartedAtMs = Date.now();
        this.setState({
          phase: data.status === "INTERPRETING" ? "INTERPRETING" : "QUEUED",
          message:
            data.status === "INTERPRETING"
              ? "AIが星座を想像しています…"
              : "順番待ち中です（ローカル機能は引き続き利用できます）",
          partial: null,
          retryAfterSeconds: null,
          canCancel: true,
          canRecheck: false,
          canDiscard: false,
        });
        await this.pollOnceAndSchedule();
        return;
      }

      const errBody = (await res.json().catch(() => null)) as ApiError | null;
      const errCode = errBody?.error?.code ?? `HTTP_${res.status}`;
      const errMsg = errBody?.error?.message ?? "生成リクエストに失敗しました";
      const retryAfter = errBody?.error?.retry_after_seconds ?? null;

      if (res.status === 503 && errCode === "QUEUE_FAILED") {
        // Job exists in DB as QUEUED; keep pending for safe retry/recheck
        pending.accepted_by_server = true;
        pending.needs_enqueue_retry = true;
        if (!(await this.store.updateGenerationPending(pending, "RECHECK"))) {
          if (this.activeJobId === pending.job_id) this.resetToIdle();
          return;
        }
        this.setState({
          phase: "RECHECK",
          message: errMsg,
          partial: pending.retry_context,
          retryAfterSeconds: retryAfter,
          canCancel: false,
          canRecheck: true,
          canDiscard: true,
        });
        return;
      }

      if (res.status >= 500) {
        this.setState({
          phase: "RECHECK",
          message: "サーバーとの通信が不安定です。状態を再確認してください。",
          partial: pending.retry_context,
          retryAfterSeconds: retryAfter,
          canCancel: false,
          canRecheck: true,
          canDiscard: true,
        });
        return;
      }

      // Definite non-accepted 4xx rejection: release lock while preserving editor draft
      await this.store.clearGenerationPending(pending.job_id);
      if (errCode === "QUOTA_EXHAUSTED" || errCode === "BUSY") {
        this.setState({
          phase: "QUOTA_EXHAUSTED",
          message: errMsg,
          partial: pending.retry_context,
          retryAfterSeconds: retryAfter,
          canCancel: false,
          canRecheck: false,
          canDiscard: false,
        });
      } else {
        this.setState({
          phase: "ERROR",
          message: errMsg,
          partial: pending.retry_context,
          retryAfterSeconds: retryAfter,
          canCancel: false,
          canRecheck: false,
          canDiscard: false,
        });
      }
    } catch {
      if (!(await this.isCurrentPending(pending))) return;
      // Network error or response lost: preserve pending for safe idempotent recheck
      this.setState({
        phase: "RECHECK",
        message: "通信が途切れました。状態を再確認してください。",
        partial: pending.retry_context,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
    }
  }

  async recheckPending(): Promise<void> {
    if (this.activeRequestInFlight) return;
    const pending = await this.store.getGenerationPending();
    if (!pending) {
      this.resetToIdle();
      return;
    }
    if (pending.job_id !== this.activeJobId) {
      this.resetToIdle();
      return;
    }

    this.pollStartedAtMs = Date.now();
    this.activeRequestInFlight = true;
    try {
      if (pending.needs_enqueue_retry) {
        this.activeRequestInFlight = false;
        // The server already authenticated the request; the original Turnstile
        // token is single-use and is intentionally not stored.
        await this.submitPending(pending, "idempotent-retry");
        return;
      }
      const res = await fetch(`/api/generations/${encodeURIComponent(pending.job_id)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${pending.job_token}` },
      });

      if (!(await this.isCurrentPending(pending))) return;

      if (res.status === 404 && !pending.accepted_by_server) {
        // Server never committed the job: safe to resend using same id/key/token
        this.activeRequestInFlight = false;
        const token = await acquireTurnstileToken("generate");
        await this.submitPending(pending, token);
        return;
      }

      if (res.ok && !pending.accepted_by_server) {
        const status = (await res.clone().json()) as GenerationJobResponse;
        if (status.status === "QUEUED") {
          this.activeRequestInFlight = false;
          await this.submitPending(pending, "idempotent-retry");
          return;
        }
      }

      await this.handleJobStatusResponse(res, pending, true);
    } catch {
      if (!(await this.isCurrentPending(pending))) return;
      this.setState({
        phase: "RECHECK",
        message: "再確認に失敗しました。通信環境を確認してください。",
        partial: pending.retry_context,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
    } finally {
      this.activeRequestInFlight = false;
    }
  }

  async cancelActive(): Promise<void> {
    this.stopPollingTimer();
    const pending = await this.store.getGenerationPending();
    if (!pending) {
      this.resetToIdle();
      return;
    }
    if (pending.job_id !== this.activeJobId) {
      this.resetToIdle();
      return;
    }

    try {
      const res = await fetch(`/api/generations/${encodeURIComponent(pending.job_id)}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${pending.job_token}` },
      });
      if (!(await this.isCurrentPending(pending))) return;
      if (res.status === 404 || res.status === 410) {
        await this.store.clearGenerationPending(pending.job_id);
        this.resetToIdle();
        return;
      }
      if (!res.ok) {
        this.setState({
          phase: "RECHECK",
          message: "キャンセル結果を確認できませんでした。再確認してください。",
          partial: null,
          retryAfterSeconds: null,
          canCancel: false,
          canRecheck: true,
          canDiscard: false,
        });
        return;
      }
      const data = (await res.json()) as GenerationJobResponse;
      if (data.status === "COMPLETED" && data.result) {
        await this.finalizeCompleted(pending, data);
      } else {
        await this.store.clearGenerationPending(pending.job_id);
        this.resetToIdle();
      }
    } catch {
      if (!(await this.isCurrentPending(pending))) return;
      this.setState({
        phase: "RECHECK",
        message: "キャンセル通信に失敗しました。状態を再確認してください。",
        partial: null,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: false,
      });
    }
  }

  async discardPending(): Promise<void> {
    this.stopPollingTimer();
    if (this.activeJobId) await this.store.clearGenerationPending(this.activeJobId);
    this.resetToIdle();
  }

  resetToIdle(): void {
    this.stopPollingTimer();
    this.activeJobId = null;
    this.setState({
      phase: "IDLE",
      message: "",
      partial: null,
      retryAfterSeconds: null,
      canCancel: false,
      canRecheck: false,
      canDiscard: false,
    });
  }

  private async pollOnceAndSchedule(): Promise<void> {
    this.stopPollingTimer();
    if (document.hidden || this.activeRequestInFlight) return;
    const pending = await this.store.getGenerationPending();
    if (!pending) {
      this.resetToIdle();
      return;
    }
    if (pending.job_id !== this.activeJobId) {
      this.resetToIdle();
      return;
    }

    const elapsedMs = Date.now() - this.pollStartedAtMs;
    if (elapsedMs >= POLL_UI_TIMEOUT_MS) {
      this.setState({
        phase: "RECHECK",
        message: "応答待機（120秒）を超えました。下のボタンから状態を再確認できます。",
        partial: null,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
      return;
    }

    this.activeRequestInFlight = true;
    let shouldContinue = false;
    try {
      const res = await fetch(`/api/generations/${encodeURIComponent(pending.job_id)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${pending.job_token}` },
      });
      if (!(await this.isCurrentPending(pending))) return;
      shouldContinue = await this.handleJobStatusResponse(res, pending, false);
    } catch {
      if (!(await this.isCurrentPending(pending))) return;
      this.setState({
        phase: "RECHECK",
        message: "通信が途切れました。状態を再確認してください。",
        partial: null,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
    } finally {
      this.activeRequestInFlight = false;
    }

    if (shouldContinue && !document.hidden) {
      const delay = Date.now() - this.pollStartedAtMs < POLL_FAST_WINDOW_MS ? POLL_FAST_MS : POLL_SLOW_MS;
      this.pollTimer = window.setTimeout(() => {
        void this.pollOnceAndSchedule();
      }, delay);
    }
  }

  private async handleJobStatusResponse(
    res: Response,
    pending: GenerationPendingRecord,
    fromRecheck: boolean
  ): Promise<boolean> {
    if (res.status === 410 || res.status === 404) {
      await this.store.clearGenerationPending(pending.job_id);
      this.setState({
        phase: "ERROR",
        message: "生成ジョブの有効期限が切れました。再度お試しください。",
        partial: pending.retry_context,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: false,
        canDiscard: false,
      });
      return false;
    }

    if (!res.ok) {
      this.setState({
        phase: "RECHECK",
        message: "ジョブ状態の取得に失敗しました。再確認してください。",
        partial: pending.retry_context,
        retryAfterSeconds: null,
        canCancel: false,
        canRecheck: true,
        canDiscard: true,
      });
      return false;
    }

    const data = (await res.json()) as GenerationJobResponse;
    if (data.status === "QUEUED" || data.status === "INTERPRETING") {
      this.setState({
        phase: data.status,
        message:
          data.status === "INTERPRETING"
            ? "AIが星座を想像しています…"
            : "順番待ち中です（キャンセル可能）",
        partial: null,
        retryAfterSeconds: null,
        canCancel: true,
        canRecheck: false,
        canDiscard: false,
      });
      if (fromRecheck) {
        const delay = POLL_FAST_MS;
        this.pollTimer = window.setTimeout(() => {
          void this.pollOnceAndSchedule();
        }, delay);
      }
      return true;
    }

    if (data.status === "COMPLETED" && data.result) {
      await this.finalizeCompleted(pending, data);
      return false;
    }

    if (data.status === "CANCELLED") {
      await this.store.clearGenerationPending(pending.job_id);
      this.resetToIdle();
      return false;
    }

    // ERROR or EXPIRED
    await this.store.clearGenerationPending(pending.job_id);
    const errorMsg =
      data.error_code === "INVALID_OUTPUT"
        ? data.partial
          ? `線画の検証に失敗しました（星座名「${data.partial.name}」は保持されています）`
          : "AI出力の形式検証に失敗しました。再度お試しください。"
        : data.error_code === "MODEL_UNAVAILABLE"
          ? "現在AIモデルが利用できません。時間をおいて再試行してください。"
          : "星座の生成に失敗しました。";

    this.setState({
      phase: "ERROR",
      message: errorMsg,
      partial: data.partial ?? pending.retry_context,
      retryAfterSeconds: null,
      canCancel: false,
      canRecheck: false,
      canDiscard: false,
    });
    return false;
  }

  private async finalizeCompleted(
    pending: GenerationPendingRecord,
    data: GenerationJobResponse
  ): Promise<void> {
    if (!data.result) return;
    const record: ConstellationRecord = {
      id: pending.local_id,
      name: data.result.name,
      motif: data.result.motif,
      type: "generated",
      stars: pending.stars,
      edges: pending.edges,
      illustration: data.result.illustration,
      anchor: pending.anchor,
      visible: true,
      created_at: new Date().toISOString(),
      parent_share_id: pending.parent_share_id,
      source_share_id: null,
      share_state: "PRIVATE",
      share_id: null,
      catalog_version: CATALOG_VERSION,
      schema_version: SCHEMA_VERSION,
    };
    if (!(await this.store.commitGeneratedConstellation(record, pending.job_id))) {
      if (this.activeJobId === pending.job_id) this.resetToIdle();
      return;
    }
    this.resetToIdle();
    await this.onCompleted(record);
  }
}
