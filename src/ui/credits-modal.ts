import type { CatalogManifest } from "../shared/types";

export function showCreditsModal(manifest: CatalogManifest | null): void {
  const existing = document.getElementById("credits-modal");
  if (existing) existing.remove();

  const backdrop = document.createElement("div");
  backdrop.id = "credits-modal";
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "データ出典とライセンス");

  const card = document.createElement("div");
  card.className = "modal-card";

  const hygCommit = manifest?.sources.hyg.commit ?? "3bf37f4b2d5460e1278286320d1d62fab9b493c1";
  const stelCommit = manifest?.sources.stellarium.commit ?? "daace2add6a1bf886e8ee1934f51e9c69f818d18";
  const catalogVer = manifest?.catalog_version ?? "hyg-v4.1-20261206";

  card.innerHTML = `
    <h2>星むすび / Hoshimusubi クレジット・ライセンス</h2>
    <p>本アプリは以下の天体カタログおよび星座データを利用しています。派生カタログ・星座線データは <strong>CC BY-SA 4.0</strong> の下で提供されます。</p>
    <ul>
      <li><strong>恒星データ</strong>: HYG v4.1 (David Nash / Astronexus) — <a href="https://github.com/astronexus/HYG-Database/blob/main/hyg/README.md" target="_blank" rel="noopener noreferrer">HYG-Database</a> / <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a><br>固定コミット: <code>${hygCommit.slice(0, 12)}</code>（太陽除外、実視等級6.5以下・星座線使用星の抽出、J2000赤経時→度換算、欠損色指数0.65補完）</li>
      <li><strong>既存星座線</strong>: Stellarium modern skyculture (Stellarium contributors) — <a href="https://github.com/Stellarium/stellarium/tree/master/skycultures/modern" target="_blank" rel="noopener noreferrer">Stellarium modern</a> / <a href="https://creativecommons.org/licenses/by-sa/4.0/" target="_blank" rel="noopener noreferrer">CC BY-SA 4.0</a><br>固定コミット: <code>${stelCommit.slice(0, 12)}</code>（IAU 88星座の連続HIP配列から無向エッジ集合へ正規化）</li>
      <li><strong>既存星座・こいぬ座ベクター線画</strong>: 本アプリ独自制作 (<code>vector-path-v1</code>, CC0)</li>
      <li><strong>カタログバージョン</strong>: <code>${catalogVer}</code></li>
    </ul>
    <div class="modal-footer">
      <button type="button" id="credits-close-btn" aria-label="クレジットを閉じる">閉じる</button>
    </div>
  `;

  backdrop.appendChild(card);
  document.body.appendChild(backdrop);

  const close = () => backdrop.remove();
  card.querySelector("#credits-close-btn")?.addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
}

export function showConfirmDialog(
  title: string,
  message: string,
  confirmLabel: string
): Promise<boolean> {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", title);

    const card = document.createElement("div");
    card.className = "modal-card";

    const h2 = document.createElement("h2");
    h2.textContent = title;
    const p = document.createElement("p");
    p.textContent = message;

    const footer = document.createElement("div");
    footer.className = "modal-footer";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "キャンセル";
    cancelBtn.setAttribute("aria-label", "キャンセル");

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "is-danger";
    okBtn.textContent = confirmLabel;
    okBtn.setAttribute("aria-label", confirmLabel);

    footer.append(cancelBtn, okBtn);
    card.append(h2, p, footer);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    const finish = (val: boolean) => {
      backdrop.remove();
      resolve(val);
    };

    cancelBtn.addEventListener("click", () => finish(false));
    okBtn.addEventListener("click", () => finish(true));
    backdrop.addEventListener("click", (e) => {
      if (e.target === backdrop) finish(false);
    });
  });
}
