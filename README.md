# 星むすび / Hoshimusubi

実在する星空を探索し、恒星を線で結んで、自分だけの星座をつくる Web アプリです。結んだ形をもとに、既存の星座やこいぬ座特例を判定するか、Cloudflare Workers AI（ローカル開発時はモック切替対応）が新しい星座の名前とベクター線画を生成し、画像出力や共有 URL（`/s/<share_id>`）での公開・派生創作が行えます。

## 現在の状態（Phase 1〜5 / Milestone 1・2 実装済み）

現在、[仕様書 v0.91](seiza_ver0.91.md) の **Phase 1（データ変換・星空描画・結線エディタ）** から **Phase 5（共有 URL・OGP SSR・閲覧モード・派生生成・秘密トークン削除・通報）** までの全アプリケーション機能が、ローカル完結構成（Wrangler ローカル D1 / Queues・モック切替）で実装済みです。

以下の事項は未実施・未検証であり、公開前の完了が必要です：

- **Cloudflare 実環境接続とデプロイ**：本番 Cloudflare アカウントへのデプロイ、実 D1 / Queues リソースの紐付け、Turnstile 実キー設定、および Workers AI（`@cf/google/gemma-4-26b-a4b-it`）の実機推論は未実施です。ローカル開発時は `.dev.vars` で `LOCAL_MOCK_AI=true` および `LOCAL_MOCK_TURNSTILE=true` を有効にすることでローカル完結で動作確認できます（未設定の本番相当環境では fail closed で動作します）。
- **Phase 6（公開前技術検証ゲート・19.2）**：実 AI 線画品質評価（28入力）・消費 Neurons / 処理時間実測、Workers CPU 10 ms 制限の実測、100星座重畳時の実機描画 FPS 測定、既存星座線画（残り65種の輪郭線画を含む）および素材ライセンスの最終検品。

## 主な機能

### 実装済み（Phase 1〜5）

- **恒星・既存星座カタログ変換**：HYG v4.1（8,922星）と Stellarium modern（照合対象80星座＋1本線特例対象8星座）を固定コミットから変換・検証。Worker 側の静的索引（`worker/catalog-star-index.json`）も同時生成。
- **WebGL 2 星空描画**：Three.js（`THREE.Points` + カスタムシェーダー）による実在配置・色指数 LUT・ガウス減衰描画、画面空間で一定幅の太線リボン描画、クォータニオン回転（極でのジンバルロックなし）とズーム（FOV 12°〜100°）。
- **星座線エディタ**：接続／削除モード切替、恒星タップ・線削除のヒットテスト（マウス／タッチ別半径、6px ドラッグ・マルチタッチ誤爆防止）、1星座最大512エッジ上限、100ステップの Undo、リセット。
- **星座判定**：0本は生成不可、1本は恒星や配置にかかわらず例外なく「こいぬ座」を返却、2本以上は既存星座との順序不問・完全一致を先に判定（いずれもサーバー通信なしでローカル完結）。
- **AI 生成バックエンド接続（Phase 3）**：
  - クライアント側で 512×512 クリーン PNG（2色インデックスカラー・128 KiB 以下）と最大96辺の補助 JSON（24 KiB 以下）を生成。
  - `POST/GET/DELETE /api/generations`、単一 `DB.batch()` による日次枠（40件 / 8,000 Neurons）・client/IP レート制限・同時アクティブ5件上限の原子的予約、Queue 消費者による条件付き claim 重複排除、UTC 23:55 締切、5分有効期限。
  - Gemma 4 呼び出し（または `LOCAL_MOCK_AI` モック）、単一 JSON コードフェンス除去＋厳格 `Vector Validator` 検証、`partial`（有効な星座名・モチーフのみ）返却からの「線画のみ再試行」、ポーリング（2秒→5秒・120秒で再照会モード）・キャンセル。
- **IndexedDB 4ストア永続化・分離 JSON バックアップ**：
  - `hoshimusubi_db` v2 の 4 ストアによる星座保存（500星座上限）・草稿自動復元・`generation:active` / `share:<id>` 排他＆再送保護・完了時原子的コミット。
  - ローカル星座データと削除用秘密トークン（警告付き別操作）の分離 JSON エクスポート／インポート（厳格スキーマ検証、重複 ID 時の新 ULID 採番）。
- **Canvas 2D 画像出力・SNS 直接共有（Phase 4）**：
  - 星座カード（`1200×1200`）・Before/After（`1600×900`）・縦長画像（`1080×1920`）・OGP プレビュー（`1200×630` 等・メディアンカット段階減色による 256 KiB 以下圧縮）に対応。
  - 出力プレビューでの一時的な不透明度・星座線・主要恒星名・中心座標切替（元データ非変更）、PNG ダウンロード、画像をクリップボードへコピー（貼付用）、OS 共有（`navigator.canShare` 対応時）、編集可能投稿テキスト、主要 SNS（X / Threads / Facebook）への直接共有リンク。
- **共有 URL・OGP SSR・閲覧・派生・通報（Phase 5）**：
  - `POST/GET/DELETE /api/shares`、`GET /api/shares/:id/preview.png`、`GET /s/:id`（HTML エスケープ済み OGP メタタグ注入・CSP・`no-store`・`no-referrer`）、`POST /api/shares/:id/report`。
  - サーバー側での恒星ID・既存星座・こいぬ座整合性検証、最終閲覧から180日保持（クローラ UA 除外・日次1回更新・取得時期限判定＋日次 Cron 物理削除）、削除後の `revoked_shares` による復活阻止、物理500件上限。
  - `/s/<share_id>` 閲覧モード、自分の星空への保存（`source_share_id` 記録）、「この星座線を編集して作る」による派生生成（`parent_share_id` 引継ぎ）、過去公開履歴からの個別公開停止、通報モーダル。
  - 応答が不明な公開要求は保存済みプレビューを表示して再確認できます。24時間を過ぎた要求は自動再送せず、「復旧情報を保管」で削除トークンを保持したうえで新しい公開へ進めます。保管された URL は公開済みかどうか未確認の場合があります。
- **天球空間配置・重畳表示**：257候補点からの解析的アンカー決定、`aeqd` / `equirectangular` / `canis_arc` 投影と de Casteljau 曲線分割・クリッピング、拡大縮小・回転調整、重なり時透明度制御・切替チップ、ラベル重なり回避、出典モーダル。

### 今後の予定（Phase 6）

- **Phase 6**：AI 品質（28入力）・Neurons/処理時間実測・Workers CPU 10ms・描画性能（100星座重畳 FPS）・素材/ライセンスの公開前技術検証ゲートおよび本番デプロイ。

## セットアップとコマンド

- **前提環境**：Node.js 22.13.0 以上の22系、または Node.js 23.4.0 以上と npm（動作確認済み：Node.js v26.14.0 / npm）。テストには `node:sqlite` を使用します。

```sh
npm ci                   # 依存パッケージのインストール
npm run build:data       # カタログ・既存星座線画・Worker用索引・マニフェストを再生成
npm run db:migrate:local # ローカル D1 データベースへマイグレーション適用
npm run typecheck        # TypeScript 型検査（フロント＋Worker）
npm test                 # Vitest 単体・D1/SQLite・IndexedDB・画像出力・共有APIテスト実行
npm run build            # 本番向け静的ビルド（dist/ 出力）
npm run preview          # ビルド結果のプレビュー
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
6. **画像出力・SNS 共有・バックアップ**：選択中パネルまたは「一覧」の「画像出力」からプレビュー・一時調整・PNG保存・画像コピー・投稿テキストコピー・主要 SNS（X / Threads / Facebook）共有を行えます。「一覧」ヘッダーの「バックアップ」からローカル星座データと秘密トークンを別々に書出し／読込みできます。
7. **共有 URL（`/s/<share_id>`）の公開・閲覧・派生**：選択中パネルまたは「一覧」の「共有」から共有 URL の発行・コピー・公開停止（過去公開を含む）を行えます。共有 URL を開くと閲覧モードになり、「自分の星空に保存」「この星座線を編集して作る」「画像出力」「通報」を利用できます。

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
├── scripts/        # HYG / Stellarium データ変換・既存星座線画・Worker索引生成
├── public/data/    # stars.v1.json, constellations.v1.json, existing-illustrations.v1.json, manifest 等
├── worker/         # Cloudflare Workers API（生成・共有・OGP SSR・通報）・Queue・Cron・静的索引
├── src/
│   ├── main.ts     # アプリ起動・ルーティング（/・/s/:id）・UI・入力イベント統合
│   ├── shared/     # 型定義・グラフ・ID・正規化JSON・PNG検証/符号化/減色・Vector Validator・投影数学・照合
│   ├── sky/        # Three.js 天球描画・シェーダー・カメラ制御
│   ├── editor/     # 編集状態・Undo・ヒットテスト・AI入力PNG描画・生成/共有クライアント
│   ├── export/     # Canvas 2D 星座カード・Before/After・縦長・OGP レンダリングと SNS 共有テキスト生成
│   ├── storage/    # IndexedDB 4ストア実装（hoshimusubi_db v2）と分離JSONバックアップ
│   ├── ui/         # ラベルオーバーレイ・Turnstile・画像出力/共有/通報/バックアップ/出典/確認モーダル
│   └── styles/     # レイアウト・カラーパレット CSS
└── tests/          # Vitest テスト（投影数学・検証器・PNG/減色/出力・SQLite D1/生成/共有/Cron・fake-indexeddb・バックアップ・カタログ）
```

## 技術スタック

| 用途 | 技術 | 状態 |
|---|---|---|
| フロントエンド | TypeScript 5.x、Vite、Three.js (WebGL 2)、HTML/CSS | 実装済み |
| データパイプライン | tsx、HYG v4.1、Stellarium modern | 実装済み |
| ローカル保存 | IndexedDB (`hoshimusubi_db` v2・4ストア)、分離 JSON バックアップ | 実装済み |
| 画像出力 | Canvas 2D、メディアンカット減色 PNG エンコーダ、SNS 直接共有 | 実装済み |
| バックエンド・配信 | Cloudflare Workers、Workers Static Assets、Wrangler | ローカル構成実装済み（生成・共有・OGP SSR・通報・Cron） |
| データベース・キュー | Cloudflare D1、Cloudflare Queues | ローカル構成実装済み（実リソース未接続） |
| AI 推論・Bot 対策 | Workers AI (`@cf/google/gemma-4-26b-a4b-it`)、Cloudflare Turnstile | 連携実装済み（ローカルはモック切替、実機未検証） |
| テスト | Vitest、`node:sqlite`、`fake-indexeddb` | 実装済み |

## 実装計画

1. **Phase 1**：恒星・星座データの変換、星空描画、結線エディタ（実装済み）
2. **Phase 2**：既存星座の判定、こいぬ座特例、天球空間配置と基本 UI（実装済み）
3. **Phase 3**：AI 推論、生成結果の検証、D1/Queue 利用枠管理、ジョブ状態管理（実装済み・実機未検証）
4. **Phase 4 / Milestone 1**：ローカル保存（IndexedDB）、分離バックアップ、Canvas 2D 画像出力・OGP 256 KiB 減色・SNS 直接共有（実装済み）
5. **Phase 5 / Milestone 2**：共有 URL、OGP SSR、閲覧・派生生成、公開停止と通報（実装済み・実環境未デプロイ）
6. **Phase 6**：公開前の性能・品質・安全性・ライセンス検証（予定）

詳細な要件、受入基準、実装順序は[仕様書](seiza_ver0.91.md)を参照してください。AI の生成品質、実環境での無料枠や処理性能、素材のライセンスなどは公開前の検証が必要です。

## データとライセンス

- **恒星データ**：HYG v4.1（David Nash / Astronexus、CC BY-SA 4.0）
- **既存星座線**：Stellarium modern（Stellarium contributors、CC BY-SA 4.0）
- **既存星座・こいぬ座ベクター線画**：独自制作（`vector-path-v1`、主要15星座およびこいぬ座の独自線画＋他星座の輪郭線画、CC0）

派生カタログ・星座線データは CC BY-SA 4.0 で提供し、アプリ内の「出典」ボタンからも出典・固定コミット・加工内容を確認できます。アプリケーションコードやこのリポジトリ自体のライセンスは、現時点では指定されていません。
