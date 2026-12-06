# 星むすび / Hoshimusubi

実在する星空を探索し、恒星を線で結んで、自分だけの星座をつくる Web アプリです。結んだ形をもとに、既存の星座やこいぬ座特例を判定するか、Cloudflare Workers AI（ローカル開発時はモック切替対応）が新しい星座の名前とベクター線画を生成します。

## 現在の状態（Phase 1〜3 ＋ IndexedDB 永続化 実装済み）

現在、[仕様書 v0.91](seiza_ver0.91.md) の **Phase 1（データ変換・星空描画・結線エディタ）**、**Phase 2（星座判定・空間配置・基本UI）**、**Phase 3（Workers 生成 API・D1/Queue 枠管理・Turnstile/Workers AI 連携）**、および Phase 4 のうち **IndexedDB 4ストア永続化（`hoshimusubi_db` v2）** が実装済みです。

以下の事項は未実装・未検証であり、今後の予定です：

- **Cloudflare 実環境接続**：本番環境へのデプロイ、実 D1 / Queues リソースの紐付け、Workers AI（`@cf/google/gemma-4-26b-a4b-it`）の実機推論テストは未実施です。ローカル開発時は `.dev.vars` で `LOCAL_MOCK_AI=true` および `LOCAL_MOCK_TURNSTILE=true` を有効にすることでローカル完結で動作確認できます（未設定の本番相当環境では fail closed で動作します）。
- **未実装機能**：Canvas 2D による画像出力（星座カード・Before/After・縦長・OGP 256 KiB 減色）、JSON エクスポート／インポート、共有 URL（`/s/<share_id>`）・OGP SSR・閲覧モード・派生生成・秘密トークン削除・通報、公開前技術検証ゲート（19.2）。

## 主な機能

### 実装済み

- **恒星・既存星座カタログ変換**：HYG v4.1（8,922星）と Stellarium modern（照合対象80星座＋1本線特例対象8星座）を固定コミットから変換・検証。
- **WebGL 2 星空描画**：Three.js（`THREE.Points` + カスタムシェーダー）による実在配置・色指数 LUT・ガウス減衰描画、画面空間で一定幅の太線リボン描画、クォータニオン回転（極でのジンバルロックなし）とズーム（FOV 12°〜100°）。
- **星座線エディタ**：接続／削除モード切替、恒星タップ・線削除のヒットテスト（マウス／タッチ別半径、6px ドラッグ・マルチタッチ誤爆防止）、1星座最大512エッジ上限、100ステップの Undo、リセット。
- **星座判定**：0本は生成不可、1本は恒星や配置にかかわらず例外なく「こいぬ座」を返却、2本以上は既存星座との順序不問・完全一致を先に判定（いずれもサーバー通信なしでローカル完結）。
- **AI 生成バックエンド接続（Phase 3）**：
  - クライアント側で 512×512 クリーン PNG（2色インデックスカラー・128 KiB 以下）と最大96辺の補助 JSON（24 KiB 以下）を生成。
  - `POST/GET/DELETE /api/generations`、単一 `DB.batch()` による日次枠（40件 / 8,000 Neurons）・client/IP レート制限・同時アクティブ5件上限の原子的予約、Queue 消費者による条件付き claim 重複排除、UTC 23:55 締切、5分有効期限。
  - Gemma 4 呼び出し（または `LOCAL_MOCK_AI` モック）、単一 JSON コードフェンス除去＋厳格 `Vector Validator` 検証、`partial`（有効な星座名・モチーフのみ）返却からの「線画のみ再試行」、ポーリング（2秒→5秒・120秒で再照会モード）・キャンセル。
- **IndexedDB 4ストア永続化（`hoshimusubi_db` v2）**：生成済み星座の保存（500星座上限）・起動時復元、編集中草稿の自動保存・復元、`pending_requests`（`generation:active`）による別タブ排他ロックと再起動時ジョブ復旧、完了時の原子的コミット。
- **天球空間配置・重畳表示**：257候補点からの解析的アンカー決定、`aeqd` / `equirectangular` / `canis_arc` 投影と de Casteljau 曲線分割・クリッピング、拡大縮小・回転調整、重なり時透明度制御・切替チップ、ラベル重なり回避、出典モーダル。

### 今後の予定（Phase 4 残り〜Phase 6）

- **Phase 4（残り）**：Canvas 2D による星座カード（1200×1200）・Before/After（1600×900）・縦長（1080×1920）・OGP（1200×630・256 KiB 以下減色圧縮）出力、JSON エクスポート／インポート。
- **Phase 5**：共有 URL（`POST/GET/DELETE /api/shares`, `GET /s/:id` OGP SSR）、閲覧モード・ローカル取り込み・派生生成、秘密トークン削除、180日自動期限切れ Cron、通報（`POST /api/shares/:id/report`）。
- **Phase 6**：AI 品質・Neurons/処理時間実測・Workers CPU 10ms・描画性能・ライセンス等の公開前技術検証ゲート。

## セットアップとコマンド

- **前提環境**：Node.js 22.13.0 以上の 22 系、または Node.js 23.4.0 以上と npm（動作確認済み：Node.js v26.14.0 / npm）。テストには `node:sqlite` を使用します。

```sh
npm ci                  # 依存パッケージのインストール
npm run build:data      # カタログ・既存星座線画・マニフェストを再生成（未取得時は自動取得）
npm run db:migrate:local # ローカル D1 データベースへマイグレーション適用
npm run typecheck       # TypeScript 型検査（フロント＋Worker）
npm test                # Vitest 単体・D1/SQLite・IndexedDB テスト実行
npm run build           # 本番向け静的ビルド（dist/ 出力）
npm run preview         # ビルド結果のプレビュー
```

### ローカルでのフル構成起動手順（フロント + Workers バックエンド）

1. `.dev.vars.example` を `.dev.vars` にコピーします（ローカル用モック AI・モック Turnstile・HMAC シークレットが有効になります）。
2. ローカル D1 マイグレーションを適用します：
   ```sh
   npm run db:migrate:local
   ```
3. 2つのターミナルで Worker と Vite 開発サーバーを起動します（Vite が `/api/*` と `/s/*` を `http://127.0.0.1:8787` へプロキシします）：
   ```sh
   npm run dev:worker
   npm run dev
   ```

`node_modules/`、`dist/`、`.cache/`、`.wrangler/` は生成物・キャッシュであり、手編集しないでください。`.dev.vars` は秘密情報を含むためコミット対象外です。

## 基本的な操作方法

1. **星空を眺める**：ドラッグで全天回転、マウスホイールまたは2本指ピンチで拡大・縮小します。
2. **星を結ぶ**：「結ぶ」モードで恒星を順にタップ／クリックして線を引き、同じ開始点を再選択するか空白の夜空をタップすると開始点を解除します。
3. **線を直す**：「線を消す」モードで編集中の線を選択して個別削除、「戻す」で Undo、「リセット」で全消去できます。
4. **星座をつくる**：1本以上結んで「星座をつくる」を押すと、1本は「こいぬ座」・既存星座はローカル判定、未知形状は Workers バックエンドへ送信され、完了後に天球上へ線画と星座名が表示されます。
5. **鑑賞と調整**：保存済み星座をタップ（重なり時は画面下の `‹ 1 / N ›` チップで切替）または右上の「一覧」から選択し、星座絵の拡大縮小・回転、表示切替、削除ができます。右上トグルから星座線・星座絵・恒星名の表示を切り替えられます。

## 構成

```text
├── index.html
├── package.json
├── tsconfig.json
├── tsconfig.worker.json
├── vite.config.ts
├── wrangler.jsonc
├── .dev.vars.example
├── migrations/     # Cloudflare D1 マイグレーション SQL (0001_initial.sql)
├── scripts/        # HYG / Stellarium データ変換・既存星座線画生成
├── public/data/    # stars.v1.json, constellations.v1.json, existing-illustrations.v1.json, manifest 等
├── worker/         # Cloudflare Workers API・Queue 消費者・Cron・Turnstile・Workers AI
├── src/
│   ├── main.ts     # アプリ起動・UI・入力イベント統合
│   ├── shared/     # 型定義・グラフ・ID・正規化JSON・PNG検証/符号化・Vector Validator・投影数学・照合
│   ├── sky/        # Three.js 天球描画・シェーダー・カメラ制御
│   ├── editor/     # 編集状態・Undo・ヒットテスト・AI入力PNG描画・生成ジョブクライアント
│   ├── storage/    # IndexedDB 4ストア実装（hoshimusubi_db v2）とリポジトリ
│   ├── ui/         # ラベルオーバーレイ・Turnstile・出典/確認モーダル
│   └── styles/     # レイアウト・カラーパレット CSS
└── tests/          # Vitest テスト（投影数学・検証器・PNG/正規化JSON・SQLite D1/Queue・fake-indexeddb・カタログ）
```

## 技術スタック

| 用途 | 技術 | 状態 |
|---|---|---|
| フロントエンド | TypeScript 5.x、Vite、Three.js (WebGL 2)、HTML/CSS | 実装済み |
| データパイプライン | tsx、HYG v4.1、Stellarium modern | 実装済み |
| ローカル保存 | IndexedDB (`hoshimusubi_db` v2・4ストア) | 実装済み（エクスポート/インポート予定） |
| 画像出力 | Canvas 2D | 予定（AI入力512px PNGのみ実装済み） |
| バックエンド・配信 | Cloudflare Workers、Workers Static Assets、Wrangler | ローカル構成実装済み（生成API・Cron） |
| データベース・キュー | Cloudflare D1、Cloudflare Queues | ローカル構成実装済み（共有テーブル含む） |
| AI 推論・Bot 対策 | Workers AI (`@cf/google/gemma-4-26b-a4b-it`)、Cloudflare Turnstile | 連携実装済み（ローカルはモック切替、実機未検証） |
| テスト | Vitest、`node:sqlite`、`fake-indexeddb` | 実装済み |

## 実装計画

1. **Phase 1**：恒星・星座データの変換、星空描画、結線エディタ（実装済み）
2. **Phase 2**：既存星座の判定、こいぬ座特例、天球空間配置と基本 UI（実装済み）
3. **Phase 3**：AI 推論、生成結果の検証、D1/Queue 利用枠管理、ジョブ状態管理（実装済み・実機未検証）
4. **Phase 4**：ローカル保存（IndexedDB 実装済み）、エクスポート/インポート・Canvas 2D 画像出力（予定）
5. **Phase 5**：共有 URL、閲覧・派生生成、公開停止と通報（予定）
6. **Phase 6**：公開前の性能・品質・安全性・ライセンス検証（予定）

詳細な要件、受入基準、実装順序は[仕様書](seiza_ver0.91.md)を参照してください。AI の生成品質、実環境での無料枠や処理性能、素材のライセンスなどは公開前の検証が必要です。

## データとライセンス

- **恒星データ**：HYG v4.1（David Nash / Astronexus、CC BY-SA 4.0）
- **既存星座線**：Stellarium modern（Stellarium contributors、CC BY-SA 4.0）
- **既存星座・こいぬ座ベクター線画**：独自制作（`vector-path-v1`、主要15星座およびこいぬ座の独自線画＋他星座の輪郭線画、CC0）

派生カタログ・星座線データは CC BY-SA 4.0 で提供し、アプリ内の「出典」ボタンからも出典・固定コミット・加工内容を確認できます。アプリケーションコードやこのリポジトリ自体のライセンスは、現時点では指定されていません。
