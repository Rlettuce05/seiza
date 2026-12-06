declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        opts: {
          sitekey: string;
          action?: string;
          callback: (token: string) => void;
          "error-callback"?: () => void;
          "expired-callback"?: () => void;
        }
      ) => string;
      remove: (widgetId: string) => void;
    };
  }
}

let scriptLoadPromise: Promise<void> | null = null;

function loadTurnstileScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (scriptLoadPromise) return scriptLoadPromise;
  scriptLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Turnstile スクリプトを読み込めませんでした"));
    document.head.appendChild(script);
  });
  return scriptLoadPromise;
}

export async function acquireTurnstileToken(action: string): Promise<string> {
  const siteKey = import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined;
  if (!siteKey || siteKey.trim() === "") {
    return "LOCAL_DEV_MOCK_TOKEN";
  }

  await loadTurnstileScript();
  if (!window.turnstile) {
    throw new Error("Turnstile が利用できません");
  }

  return new Promise((resolve, reject) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "Bot対策確認");

    const card = document.createElement("div");
    card.className = "modal-card";
    const title = document.createElement("h2");
    title.textContent = "確認";
    const desc = document.createElement("p");
    desc.textContent = "送信前に確認を行っています…";
    const host = document.createElement("div");
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "キャンセル";
    const footer = document.createElement("div");
    footer.className = "modal-footer";
    footer.appendChild(cancelBtn);
    card.append(title, desc, host, footer);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    let widgetId: string | null = null;
    const cleanup = () => {
      if (widgetId && window.turnstile) {
        try {
          window.turnstile.remove(widgetId);
        } catch {
          // ignore
        }
      }
      backdrop.remove();
    };

    cancelBtn.addEventListener("click", () => {
      cleanup();
      reject(new Error("確認がキャンセルされました"));
    });

    widgetId = window.turnstile!.render(host, {
      sitekey: siteKey,
      action,
      callback: (token) => {
        cleanup();
        resolve(token);
      },
      "error-callback": () => {
        cleanup();
        reject(new Error("Bot対策確認に失敗しました"));
      },
      "expired-callback": () => {
        cleanup();
        reject(new Error("確認の有効期限が切れました"));
      },
    });
  });
}
