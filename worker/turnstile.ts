import type { WorkerEnv } from "./env";

export type TurnstileCheckResult =
  | { ok: true }
  | { ok: false; status: number; code: string; message: string };

interface SiteverifyResponse {
  success: boolean;
  action?: string;
  hostname?: string;
}

export async function verifyTurnstileToken(
  token: unknown,
  expectedAction: string,
  clientIp: string,
  requestHostname: string,
  env: WorkerEnv
): Promise<TurnstileCheckResult> {
  if (typeof token !== "string" || token.trim().length === 0 || token.length > 4096) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_INPUT",
      message: "Turnstileトークンが不正です",
    };
  }

  if (env.LOCAL_MOCK_TURNSTILE === "true") {
    if (token === "MOCK_FAIL") {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        message: "Bot対策チェックに失敗しました",
      };
    }
    return { ok: true };
  }

  if (!env.TURNSTILE_SECRET_KEY) {
    return {
      ok: false,
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Turnstile設定が不足しています",
    };
  }

  try {
    const body = new URLSearchParams({
      secret: env.TURNSTILE_SECRET_KEY,
      response: token,
      remoteip: clientIp,
    });

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!res.ok) {
      return {
        ok: false,
        status: 503,
        code: "SERVICE_UNAVAILABLE",
        message: "Turnstile検証サービスに接続できませんでした",
      };
    }
    const data = (await res.json()) as SiteverifyResponse;
    const expectedHost = env.TURNSTILE_EXPECTED_HOSTNAME ?? requestHostname;
    if (
      !data.success ||
      data.action !== expectedAction ||
      (expectedHost && data.hostname !== expectedHost)
    ) {
      return {
        ok: false,
        status: 401,
        code: "UNAUTHORIZED",
        message: "Bot対策チェックに失敗しました",
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      status: 503,
      code: "SERVICE_UNAVAILABLE",
      message: "Turnstile検証中にエラーが発生しました",
    };
  }
}
