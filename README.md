# 星むすび / Hoshimusubi

実在する星空を探索し、恒星を線で結んで、自分だけの星座をつくる Web アプリです。結んだ形をもとに、既存の星座やこいぬ座特例を判定するか、生成AI（Cloudflare Workers AI）が新しい星座の名前とベクター線画を生成します。

現在は [仕様書 v0.10（画像共有・最小構成版）](seiza_ver0.10.md) に基づく構成へ整理・移行しています。**SNS 共有はサーバーへの公開 URL 発行ではなく、ブラウザ内で生成した PNG 画像の保存・OS 標準共有・画像コピー・主要 SNS 直接共有（トップ URL 付き）によって行う方針**です。

## 現在の状態（v0.10 移行計画・ステップ進行中）

現在のコードベースには、前仕様に基づいて実装された機能（D1・Queues・Cron・共有 URL `/s/*`・OGP 減色・通報・分離 JSON バックアップ等）が残っています。現在はローカル開発中で、本番環境への公開や共有データの公開は行っていません。これから以下のステップに沿って、コア体験（星空探索・結線・判定/AI生成・ローカル保存・PNG画像共有）を残しつつ、不要基盤を除去して最小構成へ段階的に移行します。

### 再利用する実装済みコア資産

- **恒星・既存星座カタログ**：HYG v4.1（8,922星）と Stellarium modern（照合対象80星座＋1本線特例対象8星座）の変換スクリプトおよび `public/data/` 配下の静的 JSON、静的出典ページ（`/credits`）。
- **WebGL 2 星空描画**：Three.js（`THREE.Points` + カスタムシェーダー）による実在配置・色指数 LUT・ガウス減衰、画面空間で一定幅の太線リボン描画、クォータニオン回転・ズーム（FOV 12°〜100°）。
- **結線エディタと判定**：接続／削除モード、マウス／タッチ別ヒットテスト（6px ドラッグ・マルチタッチ誤爆防止）、最大 512 エッジ、100 ステップ Undo、0本非生成／1本「こいぬ座」特例／2本以上既存星座完全一致（ローカル完結）。
- **天球空間配置・重畳表示**：257候補点からの解析的アンカー決定、`aeqd` / `equirectangular` / `canis_arc` 投影、de Casteljau 曲線分割・クリッピング、拡大縮小・回転調整、重なり透明度制御・切替チップ、ラベル重なり回避。
- **Canvas 2D 画像出力・共有 UI**：星座カード（`1200×1200`）・Before/After（`1600×900`）・縦長（`1080×1920`）の描画、プレビューでの一時調整（元データ非破壊）、PNG 保存・OS 標準共有・画像をコピー（貼付用）・編集可能投稿テキストコピー・**主要 SNS（X / Threads / Facebook）直接共有ボタン**。

SNS 直接共有ボタンは投稿画面を開き、投稿文や URL を渡します。PNG は自動添付されないため、利用者が保存した画像を添付するか、対応環境でコピーした画像を貼り付けます。移行完了後に渡す URL はゲームのトップ URL です。

## v0.10 移行・実装計画（Step 1〜6）

| Step | 内容 | 状態 |
|---|---|---|
| **Step 1** | 不要基盤（D1・Queues・Cron・`/s/*` 共有・通報・バックアップ・動的 OGP 圧縮）の除去、Wrangler / Vite 設定簡素化、データスキーマ v3 化 | 未着手 |
| **Step 2** | IndexedDB 2ストア化（`hoshimusubi_db` v3：`constellations`, `drafts`）、v2→v3 自動移行、500件上限チェック、保存失敗時の「保存のみ再試行」 | 未着手 |
| **Step 3** | クライアント同期生成（4状態 `EDITING / GENERATING / SAVING / ERROR`・120秒タイムアウト/キャンセル）と `npm run dev` 標準モック化 | 未着手 |
| **Step 4** | 単一同期 Worker API（`POST /api/generations`：Origin・208 KiB・軽量 PNG 検証・Turnstile・Workers AI 1回同期呼出し・`Vector Validator`） | 未着手 |
| **Step 5** | 画像出力のトップ URL 統一（主要 SNS 直接共有ボタン・画像コピー維持）、v0.10 受入基準（15.3）へのテスト再編、ドキュメント同期 | 未着手 |
| **Step 6** | 実環境検証・公開（Workers AI 実推論 28入力評価・Neurons・HTTP CPU 10ms・実機 FPS・既存線画とライセンス最終検品 → `npm run deploy`） | 未着手（公開前必須） |

> **注記**：Cloudflare 実環境接続および Workers AI（`@cf/google/gemma-4-26b-a4b-it`）による実機推論は未検証です。仕様書に記載の性能値・無料枠数値は設計値であり、Step 6 での実測確認が必要です。

## 技術スタック（v0.10 目標構成）

| 用途 | 技術 | 備考 |
|---|---|---|
| フロントエンド | TypeScript 5.x、Vite、HTML/CSS | 単一画面構成（`/s/*` なし） |
| 描画 | Three.js (WebGL 2)、Canvas 2D | 恒星・線画描画および PNG 画像出力 |
| 恒星・既存星座 | ビルド済み静的 JSON | HYG v4.1・Stellarium modern |
| ローカル保存 | IndexedDB (`hoshimusubi_db` v3) | `constellations` と `drafts` の2ストアのみ |
| 配信・API | Cloudflare Workers Free、Workers Static Assets、Wrangler | `assets-first`、`/api/*` のみ Worker 実行（D1 / Queues / Cron / KV / R2 不使用） |
| AI 推論・Bot 対策 | Workers AI (`@cf/google/gemma-4-26b-a4b-it`)、Cloudflare Turnstile Free | 新規AI生成時のみ `POST /api/generations` で同期呼出し |
| テスト | Vitest（将来 E2E 用に Playwright 検討） | — |

## コマンド（現行リポジトリ）

- **前提環境**：Node.js 22.13.0 以上の 22 系、または Node.js 23.4.0 以上と npm（動作確認済み：Node.js v26.14.0 / npm）。現行テストは `node:sqlite` を使用します。

```sh
npm ci             # 依存パッケージのインストール
npm run dev        # Vite 開発サーバー起動（Step 3 完了後はモック標準起動）
npm run dev:worker # ローカル Worker 起動（統合試験時）
npm run typecheck  # TypeScript 型検査
npm test           # Vitest 単体テスト実行
npm run build      # 本番向け静的ビルド（dist/ 出力）
npm run preview    # ビルド結果のプレビュー
npm run build:data # カタログ・既存星座線画・マニフェストを再生成
```

※ 現在 `package.json` には移行前の `db:migrate:local` スクリプトが残っていますが、Step 1 で D1 関連設定とともに削除し、`npm run deploy` を追加する予定です。Step 1〜4 の完了後は、通常開発は `npm ci` と `npm run dev` のみでモック起動できるようになります。

## 仕様書とドキュメント

- 現行の実装基準・移行仕様：[仕様書 v0.10（画像共有・最小構成版）](seiza_ver0.10.md)

## データとライセンス

- **恒星データ**：HYG v4.1（David Nash / Astronexus、CC BY-SA 4.0）
- **既存星座線**：Stellarium modern（Stellarium contributors、CC BY-SA 4.0）
- **既存星座・こいぬ座ベクター線画**：独自制作（`vector-path-v1`、CC0）

派生カタログ・星座線データは CC BY-SA 4.0 で提供し、静的ページ `/credits` およびアプリ内の「出典」ボタンから出典・固定コミット・加工内容を確認できます。アプリケーションコードやこのリポジトリ自体のライセンスは、現時点では指定されていません。
