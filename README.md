# 星むすび / Hoshimusubi

実在する星空を探索し、恒星を線で結んで、自分だけの星座をつくる Web アプリです。結んだ形をもとに、既存の星座を判定するか、生成AI（現在はローカル試作モック）が新しい星座の名前と線画を生成します。

## 現在の状態（Phase 1〜2 実装済み）

現在、[仕様書 v0.91](seiza_ver0.91.md) の **Phase 1（データ変換・星空描画・結線エディタ）** および **Phase 2（星座判定・空間配置・基本UI・単体テスト）** が実装済みであり、ローカル環境でビルド・起動・テストが可能です。

以下の機能は未実装（今後の予定）であり、現在は試作構成となっています：

- **未知形状の生成**：現在は `src/editor/mock-generator.ts` によるローカル試作（`Vector Validator` 検証を通過する仮生成）で動作しており、Workers AI（Gemma 4）による本推論は未接続です。
- **データ保存**：現在は `src/storage/constellation-repo.ts` の `InMemoryConstellationRepository` を使用しているため、ページを再読み込みすると作成した星座は残りません（IndexedDB `hoshimusubi_db` は Phase 4 で実装予定）。
- **未実装機能**：Cloudflare Workers / D1 / Queues / Workers AI / Turnstile バックエンド、Canvas 2D による画像出力（星座カード・Before/After・縦長・OGP）、共有 URL（`/s/<share_id>`）・派生生成・公開停止・通報、公開前ゲート検証。

## 主な機能

### 実装済み（Phase 1〜2）

- **恒星・既存星座カタログ変換**：HYG v4.1（8,922星）と Stellarium modern（照合対象80星座＋1本線特例対象8星座）を固定コミットから変換・検証。
- **WebGL 2 星空描画**：Three.js（`THREE.Points` + カスタムシェーダー）による実在配置・色指数 LUT・ガウス減衰描画、画面空間で一定幅の太線リボン描画、クォータニオン回転（極でのジンバルロックなし）とズーム（FOV 12°〜100°）。
- **星座線エディタ**：接続／削除モード切替、恒星タップ・線削除のヒットテスト（マウス／タッチ別半径、6px ドラッグ・マルチタッチ誤爆防止）、1星座最大512エッジ上限、100ステップの Undo、リセット。
- **星座判定**：0本は生成不可、1本は恒星や配置にかかわらず例外なく「こいぬ座」を返却、2本以上は既存星座との順序不問・完全一致を先に判定し、未知形状は試作モック生成を実行。
- **天球空間配置・重畳表示**：257候補点からの解析的アンカー決定、`aeqd` / `equirectangular` / `canis_arc` 投影と de Casteljau 曲線分割・クリッピング、生成済み星座の拡大縮小・回転調整、重なり時の透明度制御、重なり切替チップ、ラベル重なり回避、出典モーダル。

### 今後の予定（Phase 3〜6）

- **Phase 3**：Cloudflare Workers AI（Gemma 4）推論、D1 / Queues / Turnstile による日次無料枠管理・ジョブ状態管理。
- **Phase 4**：IndexedDB 永続化・エクスポート／インポート、Canvas 2D による星座カード・Before/After・縦長・OGP PNG 出力。
- **Phase 5**：共有 URL 発行・OGP SSR・閲覧モード・取り込み・派生生成・秘密トークンによる削除・180日自動期限切れ・通報。
- **Phase 6**：AI品質・予算・Workers CPU 10ms・描画性能・ライセンス等の公開前技術検証ゲート。

## セットアップとコマンド

- **前提環境**：Node.js 20 以上（動作確認済み：Node.js v26.14.0 LTS / npm）

```sh
npm ci             # 依存パッケージのインストール
npm run dev        # Vite 開発サーバー起動
npm run typecheck  # TypeScript 型検査（tsc --noEmit）
npm test           # Vitest 単体テスト実行
npm run build      # 本番向け静的ビルド（dist/ 出力）
npm run preview    # ビルド結果のプレビュー
npm run build:data # カタログ・既存星座線画・マニフェストを再生成
```

`npm run build:data` は `.cache/` に未取得の場合に固定コミットの HYG v4.1 と Stellarium modern を取得し、`public/data/` 配下の JSON・レポート・SHA-256 マニフェストを更新します。`node_modules/`、`dist/`、`.cache/` は手編集しないでください。

## 基本的な操作方法

1. **星空を眺める**：ドラッグで全天回転、マウスホイールまたは2本指ピンチで拡大・縮小します。
2. **星を結ぶ**：「結ぶ」モードで恒星を順にタップ／クリックして線を引き、同じ開始点を再選択するか空白の夜空をタップすると開始点を解除します。
3. **線を直す**：「線を消す」モードで編集中の線を選択して個別削除、「戻す」で Undo、「リセット」で全消去できます。
4. **星座をつくる**：1本以上結んで「星座をつくる」を押すと、判定または試作生成が実行され、天球上に線画と星座名が表示されます。
5. **鑑賞と調整**：保存済み星座をタップ（重なり時は画面下の `‹ 1 / N ›` チップで切替）または右上の「一覧」から選択し、星座絵の拡大縮小・回転、表示切替、削除ができます。右上トグルから星座線・星座絵・恒星名の表示を切り替えられます。

## 構成

```text
├── index.html
├── package.json
├── tsconfig.json
├── vite.config.ts
├── scripts/        # HYG / Stellarium データ変換・既存星座線画生成
├── public/data/    # stars.v1.json, constellations.v1.json, existing-illustrations.v1.json, manifest 等
├── src/
│   ├── main.ts     # アプリ起動・UI・入力イベント統合
│   ├── shared/     # 型定義・グラフ正規化・Vector Validator・天球投影数学・星座照合
│   ├── sky/        # Three.js 天球描画・シェーダー・カメラ制御
│   ├── editor/     # 編集状態・Undo・ヒットテスト・試作用モック生成
│   ├── storage/    # 保存インターフェースと現在のメモリ実装
│   ├── ui/         # ラベルオーバーレイ・出典/確認モーダル
│   └── styles/     # レイアウト・カラーパレット CSS
└── tests/          # Vitest 単体テスト（投影数学・検証器・エディタ・カタログ整合性）
```

## 技術スタック

| 用途 | 技術 | 状態 |
|---|---|---|
| フロントエンド | TypeScript 5.x、Vite、Three.js (WebGL 2)、HTML/CSS | 実装済み |
| データパイプライン | tsx、HYG v4.1、Stellarium modern | 実装済み |
| テスト | Vitest | 実装済み |
| ローカル保存・画像出力 | IndexedDB、Canvas 2D | 予定（現在メモリ保存） |
| バックエンド・配信 | Cloudflare Workers、Workers Static Assets、Wrangler | 予定 |
| データベース・キュー | Cloudflare D1、Cloudflare Queues | 予定 |
| AI 推論・Bot 対策 | Workers AI (`@cf/google/gemma-4-26b-a4b-it`)、Cloudflare Turnstile | 予定（現在ローカルモック） |

## 実装計画

1. **Phase 1**：恒星・星座データの変換、星空描画、結線エディタ（実装済み）
2. **Phase 2**：既存星座の判定、こいぬ座特例、天球空間配置と基本 UI（実装済み）
3. **Phase 3**：AI 推論、生成結果の検証、利用枠管理（予定）
4. **Phase 4**：ローカル保存（IndexedDB）、画像出力（Canvas 2D）（予定）
5. **Phase 5**：共有 URL、閲覧・派生生成、公開停止と通報（予定）
6. **Phase 6**：公開前の性能・品質・安全性・ライセンス検証（予定）

詳細な要件、受入基準、実装順序は[仕様書](seiza_ver0.91.md)を参照してください。AI の生成品質、実環境での無料枠や処理性能、素材のライセンスなどは公開前の検証が必要です。

## データとライセンス

- **恒星データ**：HYG v4.1（David Nash / Astronexus、CC BY-SA 4.0）
- **既存星座線**：Stellarium modern（Stellarium contributors、CC BY-SA 4.0）
- **既存星座・こいぬ座ベクター線画**：独自制作（`vector-path-v1`、主要15星座およびこいぬ座の独自線画＋他星座の輪郭線画、CC0）

派生カタログ・星座線データは CC BY-SA 4.0 で提供し、アプリ内の「出典」ボタンからも出典・固定コミット・加工内容を確認できます。アプリケーションコードやこのリポジトリ自体のライセンスは、現時点では指定されていません。
