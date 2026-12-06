# 星座生成ゲーム 仕様書

**Version 0.91（整合性レビュー・実装基準確定版）**

調査基準日：2026-12-06

改訂概要：v0.9の機能範囲およびアーキテクチャを維持しつつ、仕様記述上の微細な不整合（ID文字数・形式の統一、同時実行／待機件数表記の統一、AI応答フェンス文字列の扱い、期限切れ共有行のカウント仕様、誤字）を修正する。付録Bにレビュー記録を示す。本文の設計値は実装契約であり、実測済みの性能を意味しない。

---

## 1. プロダクト概要

### 1.1 コンセプト

実在する星空を自由に探索し、恒星同士を線で結ぶことで、機械がその接続関係を解釈し、星座名と星座絵を返すゲーム。

プレイヤーが星空に見いだした形を生成AIの想像力によって可視化し、その結果を鑑賞・共有することを目的とする。

### 1.2 体験要件

本プロダクトは、以下の体験を提供する。

- 実在する星空を自由に探索する体験
- 恒星を結び、自由な形を作る創作体験
- 自分の描いた形に対するAIの解釈を楽しむ体験
- 自分だけの星座が星空に増えていく体験
- 生成した星座をSNSで共有する体験
- 他者の星座から新しい星座を創作する体験

### 1.3 基本方針

- 実在する恒星の配置を使用する。
- 恒星間の接続は距離・形状・連結性で制限しない。資源保護の技術的上限（4.1）は設ける。
- 星座線と星座絵の厳密な形状一致を要求しない。
- 既存の星座が描かれた場合は、その星座図を返す。
- 星座線が1本の場合は、例外なくこいぬ座を返す。
- 星座の優劣を評価しない。
- 得点、ランキング、クリア条件を設けない。
- SNSを通じた自由な創作と交流を促進する。
- ユーザー登録を要求せず、基本機能を利用可能とする。
- 開発・公開・運用に伴う追加支出を0円とする。
- 星座絵は線画を基本とし、画像生成専用モデルを必要としない。

### 1.4 プラットフォーム

- **製品名**：星むすび（英語表記：`Hoshimusubi`）
- **対象環境**：WebGL 2 および IndexedDB に対応した PC・スマートフォンのモダンブラウザ（Chrome, Safari, Firefox, Edge の最新2バージョン）。
- **非対応端末処理**：WebGL 2 コンテキスト（`canvas.getContext('webgl2')`）の取得に失敗した場合、3Dキャンバスを描画せず、画面中央に「お使いのブラウザまたは端末は WebGL 2 に対応していないため、星空を表示できません」という案内メッセージを表示する。
- **インストール**：専用アプリケーションのインストールは不要。

### 1.5 予算制約

- 開発者が既に保有する機材・通信環境を利用し、新規の支出を0円とする。
- ホスティング、AI推論、データ保存、素材、ライブラリおよびドメインには無償で利用できるもののみを採用する。
- 無料枠の上限に達した場合は対象の処理を停止し、自動的な有料プランへの移行や超過課金を許容しない。

---

## 2. ゲームサイクル

### 2.1 基本サイクル

1. 星空を自由に見渡す。
2. 恒星同士を線で結ぶ。
3. 作成した星座線を確定する。
4. 機械が星座の判定または生成を行う。
5. 星座名と星座絵が星空上に表示される。
6. 生成された星座を鑑賞する。
7. 必要に応じてSNSで共有する。
8. 再び星座を作成する。

### 2.2 共有を通じた創作サイクル

1. プレイヤーが星座を生成する。
2. 星座をSNSで共有する。
3. 他のプレイヤーが共有された星座（`/s/<share_id>`）を閲覧する。
4. 「自分の星空に取り込む」または「この星座線を編集して新しく作る」を選択する。
5. 編集・再生成を行い、新たな星座を生成する。
6. 生成結果を再び共有する。

共有および派生生成は任意とし、ゲーム進行の条件にはしない。

---

## 3. 星空システム

### 3.1 恒星データ

- **採用カタログ**：HYG v4.1（David Nash / Astronexus、CC BY-SA 4.0）[R1]。
- **抽出条件**：太陽（`id=0` または `proper="Sol"`）を除外し、実視等級 $m \le 6.5$ の恒星と、採用する既存星座線に登場する全恒星の和集合を抽出する。
- **ID規則**：HIP番号が存在する場合は `hip:<整数>`（例：`hip:32349`）、存在しない場合は `hyg41:<レコードid>` を一意な識別子とする。
- **座標変換**：赤経 `ra`（時単位 $0 \le \text{ra} < 24$）を $15$ 倍して度（$0^\circ \le \alpha < 360^\circ$）に換算し、赤緯 `dec` は度（$-90^\circ \le \delta \le 90^\circ$）、HYGのJ2000座標を使用する。HIP番号の重複時は、有限値を持つ行のうちHYG id最小を採用し、重複を記録する。
- **欠損値・異常値処理**：`ci`（色指数）が欠損しているレコードは `0.65`（描画上の中性に近い白）を代入する。`ra`, `dec`, `mag` のいずれかが非有限値または欠損のレコードはビルド時に除外し、除外件数をビルドログへ出力する。既存星座線に必要な HIP 番号が解決できない場合はビルドをエラー終了させる。
- **ビルド成果物フォーマット**：クライアント配信用の静的JSONファイル（`stars.v1.json`）として出力し、SHA-256ハッシュをマニフェストに記録する。

| フィールド | 型 | 内容 |
|---|---|---|
| `id` | `string` | 恒星の一意な識別子（`hip:<number>` または `hyg41:<number>`） |
| `name` | `string \| null` | 固有名（HYGの `proper` フィールド。存在しない場合は `null`） |
| `ra` | `number` | 赤経（度、$0 \le \text{ra} < 360$） |
| `dec` | `number` | 赤緯（度、$-90 \le \text{dec} \le 90$） |
| `magnitude` | `number` | 実視等級 |
| `color_index` | `number` | $B-V$ 色指数（欠損時は `0.65`） |

### 3.2 天球モデル

観測者を原点とする右手系3次元単位球面上に恒星を配置する。赤経 $\alpha$（rad）、赤緯 $\delta$（rad）としたとき、方向ベクトル $\mathbf{v} = (x, y, z)$ を以下のように定義する。

$$
x = \cos(\delta) \cos(\alpha)
$$

$$
y = \cos(\delta) \sin(\alpha)
$$

$$
z = \sin(\delta)
$$

恒星間の物理的な距離は扱わず、全恒星を半径 $R = 1.0$ の球面上に配置する。初期カメラの視線方向は冬の大三角付近（$\alpha = 90^\circ, \delta = 10^\circ$）、上方向は天の北極 $(0, 0, 1)$ とする。

### 3.3 星空描画仕様

| 項目 | 確定仕様 |
|---|---|
| 描画エンジン | Three.js `WebGLRenderer`（WebGL 2、`antialias: true`、`pixelRatio = Math.min(window.devicePixelRatio, 2)`）[R9] |
| 恒星描画方式 | `THREE.Points` ＋ カスタム `ShaderMaterial`（恒星本体は1ドローコール一括描画） |
| 点サイズ計算 | $s_{\text{css}} = \text{clamp}(2.4 + 0.72 \times (6.5 - m),\ 2.4,\ 8.2)$（単位：CSS px） |
| 等級別の明るさ | $b = \text{clamp}((6.5 - m) / 8.0,\ 0,\ 1)$、中心のアルファ値 $a = 0.40 + 0.60b^{0.8}$ |
| ポイントスプライト減衰 | フラグメントシェーダー内で中心距離 $d \in [0, 1]$ に対し $\exp(-2.5d^2)\left(1-\operatorname{smoothstep}(0.75,1.0,d)\right)$ を乗算 |
| 色指数LUT | $B-V$ を区分線形補間：`-0.3: #A8C8FF`, `0.0: #E2EBFF`, `0.65: #FFF4E0`, `1.5: #FFC18A`, `2.0: #FF9B70`（範囲外はクランプ） |
| カメラ制御 | 垂直画角 $\text{fov} \in [12^\circ, 100^\circ]$（初期値 $60^\circ$）、クォータニオン回転（天の北極・南極でのジンバルロックなし） |
| 初期表示状態 | 既存星座線・既存星座名はすべて非表示 |

星の視認性を改善するため、点のサイズと明るさの計算は v0.91 策定後に調整した。実機ごとの見え方は引き続き確認する。

観測地点、日時、地球の自転・公転による見え方の変化は実装対象外とする。

---

## 4. 星座線エディタ

### 4.1 星座線の定義

星座線を恒星を頂点とする無向グラフ $G = (V, E)$ として扱う。

- $V \subseteq \text{StarID}$：エッジの端点として参照されている恒星IDの集合（エッジ削除で孤立した恒星は自動的に $V$ から除外される）。
- $E \subseteq \{\{u, v\} \mid u, v \in V,\ u \neq v\}$：無向エッジの集合。

**許容する構造**：分岐、交差、閉路、非連結グラフ、異なる星座による恒星の共有、長距離の恒星間接続。

**技術的上限**：1星座につき512エッジ（最大1024端点）、ローカル保存500星座。上限到達時は追加のみ無効化し、編集・削除・出力は維持する。既存データのエッジ数が上限を超える場合はビルドを停止する。

**禁止する構造**：同一恒星への自己ループ（$u = v$）、同一グラフ内の重複エッジ、恒星以外の位置を端点とするエッジ。

### 4.2 星座線の描画

恒星間を天球上の最短大円弧で接続する。端点は恒星IDの辞書順（`a < b`）で正規化する。

- **通常ケース（$\|\mathbf{a} + \mathbf{b}\| \ge 10^{-10}$ かつ角距離 $\Omega \ge 10^{-10}$）**：角距離 $\Omega = \text{atan2}(\|\mathbf{a} \times \mathbf{b}\|, \mathbf{a} \cdot \mathbf{b})$ とし、分割数 $N = \max(1, \lceil \Omega / (1^\circ \text{ in rad}) \rceil)$ で球面線形補間（SLERP）を行う。
- **対蹠点ケース（$\|\mathbf{a} + \mathbf{b}\| < 10^{-10}$）**：$\mathbf{a}$ との絶対内積が最小となる標準基底ベクトル $\mathbf{e} \in \{(1,0,0), (0,1,0), (0,0,1)\}$（同値時は $x \to y \to z$ 順）を選び、$\mathbf{t} = \text{normalize}(\mathbf{e} - (\mathbf{e} \cdot \mathbf{a})\mathbf{a})$ として $\mathbf{p}(u) = \mathbf{a}\cos(\pi u) + \mathbf{t}\sin(\pi u)$（$u = k / 180,\ k = 0 \dots 180$）を採用する。
- **同方向ケース（$\Omega < 10^{-10}$）**：データ上のエッジは維持し、画面上は単一点として描画する。
- **線描画ジオメトリ**：WebGLの `gl.LINE_WIDTH` 制限を回避するため、画面空間で一定の幅を持つ太線リボンメッシュ（三角形ストリップ）として描画する。同じ分割頂点列をスクリーン座標へ投影した折れ線を 4.5 の選択判定にも使用する。

### 4.3 編集モードと基本操作

エディタは「接続モード（通常）」と「削除モード」の2状態を持つ。

#### 接続モード（初期状態）

| 操作 | 処理 |
|---|---|
| 恒星を選択（開始点なし） | 接続開始点として指定（生成済み星座が選択中の場合は自動で選択解除） |
| 別の恒星を選択（開始点あり） | 開始点との間にエッジを追加し、選択した恒星を次の開始点に更新（既に同一エッジが存在する場合は追加せず開始点のみ更新） |
| 現在の開始点を選択 | 接続開始点を解除（選択解除） |
| 接続済み恒星を選択（開始点なし） | 接続開始点として指定 |
| 星空の空白領域を選択 | 接続開始点または選択中星座を解除（選択解除） |
| リセット操作 | 編集中の全エッジを削除し、選択状態を解除 |
| Undo操作 | 直前の編集操作を取り消す |
| 生成操作 | 現在のグラフを確定し、判定・生成へ移行 |

#### 削除モード

| 操作 | 処理 |
|---|---|
| 編集中の星座線を選択 | 指定したエッジを個別削除 |
| 削除モードの終了 | 接続モードへ復帰 |

- 削除モードへの切り替え時は、現在の接続開始点および選択中星座を解除する。
- エッジを個別削除しても、現在の接続開始点（存在する場合）は維持する。

### 4.4 Undo

- **Undo対象**：エッジ追加（1本単位）、エッジ個別削除（1本単位）、エッジ一括削除（リセット、全削除を1操作として記録）。
- **Undo対象外**：視点移動、拡大・縮小、編集モード切替、接続開始点の選択変更、生成済み星座の選択・調整。
- **履歴上限と初期化**：Undoスタックは最大 100 ステップまで保持し、超過時は最古の履歴から破棄する。星座生成完了時に編集グラフ・開始点・派生元・Undo履歴を初期化する。Undoでグラフを戻しても開始点は解除する。保存に失敗した場合は初期化しない。

### 4.5 選択判定（ヒットテスト）

ポインターダウンからの最大移動距離が **6 CSS px 未満** の場合のみ「タップ／クリック」と判定し、6 CSS px 以上またはマルチタッチ（ピンチ）発生時は視点操作とみなして選択判定を行わない。

| 項目 | 確定値 |
|---|---|
| 恒星の選択半径（マウス） | `12 CSS px` |
| 恒星の選択半径（タッチ） | `24 CSS px` |
| 星座線の選択距離（マウス） | `10 CSS px` |
| 星座線の選択距離（タッチ） | `20 CSS px` |
| ドラッグ判定距離 | `6 CSS px` |

- **判定優先順位（接続モード）**：
  1. 恒星の選択半径内に恒星が存在する場合：スクリーン距離が最小の恒星を選択し、接続操作を実行する。
  2. 恒星に該当せず、かつ接続開始点が未選択の場合：生成済み可視星座の描画線・星座線の選択距離（マウス `10 CSS px` / タッチ `20 CSS px`）内に該当する星座があれば、その星座を選択状態にする（詳細は 8.3）。
  3. いずれにも該当しない場合：接続開始点および選択中星座を解除する。
- **判定優先順位（削除モード）**：編集中の星座線（投影された大円弧の折れ線）のみを対象とし、選択距離内で最も近いエッジを1本選択する。距離同値時は正規化エッジID順。背面・near面外の点は除外し、線分をカメラのクリップ空間で切断してからヒットテストする。pointercancel、UI起点、複数指操作後のpointerupでは結線しない。
- **ホバー／ハイライト**：マウス操作時はホバー中の候補恒星（接続モード）または候補エッジ（削除モード）をハイライト表示する。

---

## 5. 星座判定システム

### 5.1 判定優先順位

| 優先順位 | 条件 | 処理 |
|---|---|---|
| 1 | $|E| = 0$（エッジ数が0） | 生成処理を行わない（生成ボタンは無効化） |
| 2 | $|E| = 1$（エッジ数が1） | こいぬ座を返す |
| 3 | $|E| \ge 2$ かつ既存星座の定義と完全一致 | 対応する既存星座を返す |
| 4 | 上記以外 | AIによる新規星座生成を実行する |

### 5.2 こいぬ座の特例

$|E| = 1$ の場合、恒星ID・明るさ・角距離・天球位置・既存星座との一致にかかわらず、例外なくこいぬ座（`type: "canis_minor"`, `name: "こいぬ座"`, `motif: "小さな犬"`）を返す。本処理では生成AIを使用しない。

こいぬ座の固定ベクター線画（`vector-path-v1`、基準点 `(128, 256)` と `(384, 256)` に対応）は以下の定義を採用する。

```json
{
  "format": "vector-path-v1",
  "paths": [
    {"commands": [["M", 128, 256], ["L", 170, 215], ["L", 230, 220], ["L", 310, 210], ["L", 355, 175], ["L", 384, 195], ["L", 365, 225], ["L", 384, 256]]},
    {"commands": [["M", 170, 215], ["L", 145, 185], ["L", 165, 200]]},
    {"commands": [["M", 230, 220], ["L", 215, 285], ["L", 205, 310]]},
    {"commands": [["M", 310, 210], ["L", 325, 285], ["L", 335, 310]]},
    {"commands": [["M", 128, 256], ["Q", 105, 245, 92, 225]]}
  ]
}
```

### 5.3 既存星座との照合

- 入力エッジ集合 $E_{\text{in}}$ と既存星座定義のエッジ集合 $E_{\text{def}}$ について、各エッジを辞書順正規化ペア `min(u, v) + "|" + max(u, v)` の集合へ変換し、集合として完全一致（$|E_{\text{in}}| = |E_{\text{def}}|$ かつ $E_{\text{in}} = E_{\text{def}}$）する場合に一致と判定する。
- エッジの追加順序、恒星の選択順序、カメラの向き・画角は判定に影響しない。
- 同一エッジ集合が複数の定義に一致する場合は、IAU 3文字略号の辞書順で最初の定義を採用する。

### 5.4 既存星座データ

- **採用データ**：Stellarium の `skycultures/modern/index.json`（CC BY-SA 4.0）[R2] から、IAU 88星座略号に対応する結線定義のみを抽出する [R3]。連続するHIP番号配列 `[h_1, h_2, ..., h_k]` を隣接無向エッジ `{hip:h_i, hip:h_{i+1}}` の集合へ変換する（同一HIP同士の自己ループや重複エッジは変換時に除去）。
- **ビルド時検査**：出典コミットハッシュを固定し、全88略号の対応状況、HIPの解決可否、エッジ数0（線定義なし）、エッジ数1（こいぬ座特例により既存星座として出現しない対象）、およびエッジ数2以上の照合対象星座一覧をビルドレポート（`constellations-report.json`）に出力する。
- **既存星座線画**：照合対象となる全星座（エッジ数2本以上の全対象星座）と、全1本線に使用するこいぬ座1種の独自ベクター線画（`vector-path-v1`、CC0）を作成・検品し、静的アセット（`existing-illustrations.v1.json`）として同梱する。

---

## 6. 新規星座生成

### 6.1 生成方針

- 既存星座に該当しない星座線について、生成AIを使用して自由な解釈を行う。
- 形状の単純さ・複雑さ・抽象性を理由に生成を拒否しない。
- 星座線と星座絵の厳密な形状一致を要求しない。
- 同じ星座線から異なる星座が生成されることを許容し、自動キャッシュや類似度・品質スコアの提示は行わない。

### 6.2 AI入力画像仕様

| 項目 | 確定仕様 |
|---|---|
| 解像度 | `512 × 512 px`（PNG形式、クライアント側 OffscreenCanvas / HTMLCanvasElement で生成し、128 KiBを超える場合はグレースケールまたはインデックスカラーPNGに再符号化する。なお超過する場合は技術的失敗として草稿を保持） |
| 背景色 | `#000000`（不透明黒） |
| 恒星描画 | 塗りつぶし円、色 `#FFFFFF`、半径 `4 px`（エッジに含まれない未選択恒星は描画しない） |
| 星座線描画 | ストローク幅 `2 px`、色 `#FFFFFF`、丸端（`lineCap = 'round'`） |
| 余白 | 7.3 の投影規則に従い、最大辺を `0.7` で割った正方形（各辺 `15%` 余白）に正規化（広域円筒図法は7.3 Bの中央帯を優先） |
| 除外要素 | 恒星名、操作UI、他の星座線・星座絵は一切描画しない |

### 6.3 構造化入力JSON

全グラフはクライアントに保持し、AIには視覚情報と有界の補助データだけを渡す。エッジを正規化・辞書順ソートして $k=\min(96,|E|)$ 本を添字 $\lfloor i|E|/k\rfloor$ ($i=0,\dots,k-1$) で選ぶ。`stars` は選択したエッジの端点のみ（最大192件）とし、辞書順に `s001` から連番を付与する。画像にはサンプリングせず全エッジを描画する。

```json
{"total_stars":3,"total_edges":2,"stars":[{"id":"s001","x":0.2,"y":0.4},{"id":"s002","x":0.5,"y":0.7},{"id":"s003","x":0.8,"y":0.3}],"edges":[["s001","s002"],["s002","s003"]]}
```

座標は左上原点の `[0,1]`、小数第3位丸め。`total_stars`・`total_edges` は元グラフの件数であり、補助配列件数と区別する。サーバーは型、有限性、範囲、ユニークID、エッジ端点参照、重複、自己ループ、件数の上下限を確認する。補助JSONは24 KiB以下。入力画像とのピクセル単位の整合性はサーバーでは保証せず、公開データと同様に外部入力として扱う。

### 6.4 モチーフと線画の生成（Workers AI 仕様）

- **使用モデル**：Cloudflare Workers AI `@cf/google/gemma-4-26b-a4b-it` [R4–R6]
- **推論パラメータ**：`temperature: 0.7`, `top_p: 0.95`, `max_completion_tokens: 4096`, `stream: false`
- **システムプロンプト（固定）**：

```text
あなたは星空の線画から新しい星座を想像する天文図イラストレーターです。
入力された画像（512x512の黒背景に白点と白線で描かれた星座線）と頂点・辺の座標データを見て、自由にモチーフを連想し、日本語の星座名・短いモチーフ説明・単色ベクター線画（vector-path-v1）をJSONのみで出力してください。

ルール：
1. 正解はありません。動物、植物、道具、建物、架空の生物、自然現象、抽象概念など自由に連想してください。
2. 星座名（name）は必ず「○○座」の形式で2〜40文字にしてください。
3. モチーフ（motif）は1〜120文字の簡潔な日本語フレーズにしてください（神話や長文解説は不要）。
4. 線画（illustration）は 0〜512 の整数座標系で、入力された星の位置や全体の構図に大まかに沿うように描いてください。ただし入力の星座線そのものをなぞるだけではいけません。
5. 描画命令は "M"（移動、2整数）、"L"（直線、2整数）、"Q"（二次ベジェ曲線、4整数）、"Z"（パスを閉じる、0引数）のみを使用してください。三次ベジェ "C" は仕様上使用しないでください。
6. パス数は 4〜16 本（最大24本）、全命令数の合計は 80 個以下（最大128個）を目安とし、少ない線でも何が描かれているか一目で分かるクリーンな輪郭線にしてください。
7. 各パスは必ず ["M", x, y] で始まり、途中に "M" を含めず、"Z" を使う場合はパスの末尾のみに置いてください。
8. JSON以外のテキスト、Markdownのコードブロック記号、説明文、SVGタグは一切出力しないでください。
```

- **ユーザープロンプトテンプレート**：
  - 通常時：`以下の星座線データと添付画像から、新しい星座を1つ創作してください。\n${JSON.stringify(structuredInput)}`
  - 線画のみ再試行時（6.6）：`以下の星座線データと添付画像から、星座名「${existingName}」（モチーフ：${existingMotif}）にふさわしいベクター線画を描き直してください。name と motif はそのまま維持してください。\n${JSON.stringify(structuredInput)}`
- **API契約**：Workers AI Binding の chat messages を使用し、user content にテキストと `image_url`（`data:image/png;base64,...`）を添付する。画像形式・応答エンベロープはモデル別APIの公開前スモーク試験で確認する [R4]。推論は1回のみ。`max_completion_tokens` の実効上限も確認する。
- **JSON出力契約とパース前処理**：固定プロンプトでJSONを要求する。Workers AI共通JSON Mode資料の対応モデル一覧とモデル個別のAPI記述が一致していないため [R7]、初期実装は `response_format` を送らない。応答テキストのパース前処理では、前後の空白（trim）および先頭・末尾の単一 Markdown JSON フェンス（`^```(?:json)?\s*` と `\s*```$`）のみを除去したうえで `JSON.parse` を実行する。フェンス外に自然文の解説等が混入している場合は構文エラー（`INVALID_OUTPUT`）として厳格に拒否する。
- **正規スキーマ**：以下はローカル／サーバーの検証に用いる JSON Schema Draft 2020-12 の構造部分。命令の意味制約は6.5で追加検証する。

```json
{
  "type": "object",
  "additionalProperties": false,
  "required": [
    "name",
    "motif",
    "illustration"
  ],
  "properties": {
    "name": {
      "type": "string",
      "minLength": 2,
      "maxLength": 40,
      "pattern": "座$"
    },
    "motif": {
      "type": "string",
      "minLength": 1,
      "maxLength": 120
    },
    "illustration": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "format",
        "paths"
      ],
      "properties": {
        "format": {
          "const": "vector-path-v1"
        },
        "paths": {
          "type": "array",
          "minItems": 1,
          "maxItems": 24,
          "items": {
            "type": "object",
            "additionalProperties": false,
            "required": [
              "commands"
            ],
            "properties": {
              "commands": {
                "type": "array",
                "minItems": 2,
                "maxItems": 64,
                "items": {
                  "oneOf": [
                    {
                      "type": "array",
                      "prefixItems": [
                        {
                          "const": "M"
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        }
                      ],
                      "minItems": 3,
                      "maxItems": 3
                    },
                    {
                      "type": "array",
                      "prefixItems": [
                        {
                          "const": "L"
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        }
                      ],
                      "minItems": 3,
                      "maxItems": 3
                    },
                    {
                      "type": "array",
                      "prefixItems": [
                        {
                          "const": "Q"
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        },
                        {
                          "type": "integer",
                          "minimum": 0,
                          "maximum": 512
                        }
                      ],
                      "minItems": 5,
                      "maxItems": 5
                    },
                    {
                      "type": "array",
                      "prefixItems": [
                        {
                          "const": "Z"
                        }
                      ],
                      "minItems": 1,
                      "maxItems": 1
                    }
                  ]
                }
              }
            }
          }
        }
      }
    }
  }
}
```

### 6.5 星座絵のベクター線画検証仕様（`Vector Validator`）

AI出力・既存素材・共有データのすべてに対し、以下の厳格検証を実行する。1つでも違反した場合は無効データとして拒否する。

1. 全階層で未知キーを拒否すること。各パスの命令数は2〜64。JSON全体のUTF-8バイト長が `32,768 bytes (32 KiB)` 以下であること。
2. `name` は制御文字を含まず末尾が「座」の `2〜40` Unicodeコードポイント、`motif` は制御文字を含まない `1〜120` Unicodeコードポイントであること。
3. `illustration.format === "vector-path-v1"` であること。
4. `paths` は `1〜24` 要素の配列であり、全パスの `commands` 合計要素数が `128` 以下であること。
5. 各パスについて：
   - 先頭命令 `commands[0]` は `["M", x, y]` であること。
   - 2番目以降の命令は `["L", x, y]`（長さ3）、`["Q", cx, cy, x, y]`（長さ5）、または末尾要素のみ `["Z"]`（長さ1）であること（途中の `M` および `Z` は禁止）。
   - すべての座標値は `Number.isInteger(v) && v >= 0 && v <= 512` を満たすこと。
   - 少なくとも1つの非退化描画セグメント（`L` の終点が現在点と異なる、または `Q` の制御点・終点の少なくとも一方が現在点と異なる）を含むこと（`M` と `Z` のみの退化パスは不可）。

**共通描画スタイル**：線色 `#E8D8A8`、標準不透明度 `0.8`、線幅 `1.5 CSS px`、端点・接合部は丸型、塗りつぶしなし。SNS出力画像（1200px基準）では短辺比に応じた比例線幅で描画する。

### 6.6 出力検証失敗時のフォールバック

- JSONパースまたは `Vector Validator` で失敗した場合、描画・保存・公開は行わず、ジョブエラーコード `INVALID_OUTPUT` を返す。
- パース結果のうち `name` と `motif` のみが有効基準を満たしていた場合、サーバーは `partial` としてそれらだけを返し、クライアントはそれらを保持し、「線画のみ再試行」ボタンから再推論を実行できるようにする。
- 再試行はユーザーの明示操作のみで行い、自動リトライは行わない（再試行も新規ジョブとして日次枠を消費する）。

---

## 7. 星座絵の空間配置

### 7.1 基本方針

星座絵をスクリーン座標ではなく天球上の3次元空間に固定し、カメラの回転・画角変更時に恒星と完全に同期して追従させる。

### 7.2 アンカーの決定

1. 構成恒星IDを辞書順にソートし、単位方向ベクトルの平均 $\bar{\mathbf{v}} = \frac{1}{|V|}\sum_{u \in V} \mathbf{v}_u$ を求める。$\|\bar{\mathbf{v}}\| \ge 10^{-8}$ なら $\mathbf{c}_0 = \bar{\mathbf{v}} / \|\bar{\mathbf{v}}\|$、それ以外は辞書順最小の恒星の方向ベクトルを $\mathbf{c}_0$ とする。
2. $\mathbf{c}_0$ に加えて、決定的な256点 Fibonacci 球面グリッド（$i = 0 \dots 255$ に対し $z_i = 1 - \frac{2i + 1}{256},\ r_i = \sqrt{1 - z_i^2},\ \phi_i = 2\pi i / \varphi^2$、$\varphi = \frac{1 + \sqrt{5}}{2}$）の計257候補点 $\mathbf{q}$ について、グラフの全大円弧に対する最大角距離 $\theta_{\max}(\mathbf{q})$ を厳密計算する。
   - 弧を $\mathbf{p}(t)=\mathbf{a}\cos t+\mathbf{d}\sin t$ ($0\le t\le\Omega$) とする。通常は $\mathbf{d}=\operatorname{normalize}((\mathbf{a}\times\mathbf{b})\times\mathbf{a})$、対蹠点は4.2の接線と $\Omega=\pi$、同方向は端点のみ。$A=\mathbf{q}\cdot\mathbf{a}, B=\mathbf{q}\cdot\mathbf{d}$ とし、$A\cos t+B\sin t$ の最小値を両端点および区間内の $t=\operatorname{atan2}(B,A)+k\pi$ 全てで求める。内積を[-1,1]へクランプして arccos。
3. $\theta_{\max}(\mathbf{q})$ を最小化する候補を投影中心 $\mathbf{c}$ として採用する（同値時は候補インデックス順）。
4. 天の北極 $\mathbf{n} = (0, 0, 1)$ を $\mathbf{c}$ の接平面へ射影し、$\mathbf{v}_{\text{raw}} = \mathbf{n} - (\mathbf{n} \cdot \mathbf{c})\mathbf{c}$ とする。$\|\mathbf{v}_{\text{raw}}\| \ge 10^{-8}$ なら $\mathbf{v} = \mathbf{v}_{\text{raw}} / \|\mathbf{v}_{\text{raw}}\|$、それ以外は $\mathbf{v}=\operatorname{normalize}(\mathbf{e}-(\mathbf{e}\cdot\mathbf{c})\mathbf{c})$ とし、$\mathbf{e}$ は中心と絶対内積が最小の標準基底（同値はx,y,z順）とする。横軸基底は $\mathbf{u} = \mathbf{v} \times \mathbf{c}$（単位ベクトル）とする。

### 7.3 局所座標系への投影と逆投影

#### A. 標準投影：正距方位図法（`projection: "aeqd"`）[R8]

- **順投影**：方向ベクトル $\mathbf{p}$ に対し、$\theta = \text{atan2}(\|\mathbf{c} \times \mathbf{p}\|, \mathbf{c} \cdot \mathbf{p})$。$\theta < 10^{-12}$ なら $(x, y) = (0, 0)$、それ以外は接線単位ベクトル $\mathbf{t} = \frac{\mathbf{p} - (\mathbf{c} \cdot \mathbf{p})\mathbf{c}}{\|\mathbf{p} - (\mathbf{c} \cdot \mathbf{p})\mathbf{c}\|}$ を用いて $x = \theta(\mathbf{t} \cdot \mathbf{u}),\ y = \theta(\mathbf{t} \cdot \mathbf{v})$ とする。
- **描画範囲（`bounds`）**：適用条件の最大角距離が150°以下の場合に限り、全大円弧のサンプル点を順投影した軸並行バウンディングボックス $[x_{\min}, x_{\max}] \times [y_{\min}, y_{\max}]$ を求め、中心 $(x_c, y_c) = \left(\frac{x_{\min}+x_{\max}}{2}, \frac{y_{\min}+y_{\max}}{2}\right)$、辺長 $S = \frac{\max(x_{\max}-x_{\min},\ y_{\max}-y_{\min},\ 0.25^\circ \text{ in rad})}{0.7}$ とする。論理座標 $(X, Y) \in [0, 512]^2$ との対応は $x = x_c + \left(\frac{X}{512} - 0.5\right)S,\ y = y_c + \left(0.5 - \frac{Y}{512}\right)S$ とする（`Y` は上が0、天球の `y` は上が正）。
- **適用条件**：全弧の最大角距離 $\theta_{\max}(\mathbf{c}) \le 150^\circ$ かつ、正方形四隅の距離 $\sqrt{(|x_c| + 0.5S)^2 + (|y_c| + 0.5S)^2} < \pi - 1^\circ$ を満たす場合に `aeqd` を採用する。
- **逆投影**：局所平面座標 $(x, y)$ から $r = \sqrt{x^2 + y^2}$ とし、$r < 10^{-12}$ なら $\mathbf{p} = \mathbf{c}$、それ以外は $\mathbf{p} = \mathbf{c}\cos r + (x\mathbf{u} + y\mathbf{v})\frac{\sin r}{r}$ で単位球面へ戻す。

#### B. 広域フォールバック投影：回転済み正距円筒図法（`projection: "equirectangular"`）

- `aeqd` の適用条件を満たさない極広域星座（角半径・正方形四隅のいずれかの適用条件を満たさないもの）に適用する。
- **順投影**：経度 $\lambda = \text{atan2}(\mathbf{p} \cdot \mathbf{u},\ \mathbf{p} \cdot \mathbf{c}) \in [-\pi, \pi]$、緯度 $\phi = \text{asin}(\text{clamp}(\mathbf{p} \cdot \mathbf{v}, -1, 1)) \in [-\pi/2, \pi/2]$ とする。$512 \times 512$ 論理座標および AI入力画像では、縦 $Y \in [128, 384]$（中央帯 2:1 領域）に写像する：$X = 256\left(1 + \frac{\lambda}{\pi}\right),\ Y = 256\left(1 - \frac{\phi}{\pi}\right)$。上下余白（$Y < 128$ および $Y > 384$）はAI入力画像では黒塗り、イラスト逆投影時はクリップする。
- **逆投影**：論理座標 $(X, Y)$（$128 \le Y \le 384$ の有効域内）から $\lambda = \pi\left(\frac{X}{256} - 1\right),\ \phi = \pi\left(1 - \frac{Y}{256}\right)$ とし、$\mathbf{p} = \mathbf{c}\cos\phi\cos\lambda + \mathbf{u}\cos\phi\sin\lambda + \mathbf{v}\sin\phi$ で逆投影する。

- 円筒図法では `bounds={cx:0,cy:0,size:2π}` を固定値とし、投影計算には使用しない。経度継ぎ目を跨ぐ弧は連続経度にアンラップ後、±πで分割し両端へ描画する。極では経度が未定義のため、入射・出射方向ごとに線を分割する。画像上の横断線を作らない。

### 7.4 星座絵の配置データ構造（`AnchorData`）

```json
{
  "projection": "aeqd",
  "center": [0.0, 1.0, 0.0],
  "basis_u": [-1.0, 0.0, 0.0],
  "basis_v": [0.0, 0.0, 1.0],
  "bounds": {
    "cx": 0.0,
    "cy": 0.0,
    "size": 0.35
  },
  "scale": 1.0,
  "rotation": 0.0
}
```

- 曲線（`Q`）は de Casteljau 法で再帰分割し、論理座標での平坦化誤差 $\le 0.5$ かつ逆投影後の球面隣接点角距離 $\le 1^\circ$（最大分割深度 12、全星座絵あたり最大8192頂点）を満たす折れ線へ変換して 3D 空間上に描画する。
- 手動調整（`scale`, `rotation`）は、逆投影前の論理座標 $(X, Y)$ に対し中心 $(256, 256)$ を基準として回転 `rotation`（rad）と拡大率 `scale`（範囲 `[0.25, 4.0]`）を適用する。`aeqd` は変換後の半径が $\pi-10^{-6}$ 未満となる領域でパスを切断し、円筒図法は中央帯の矩形で切断する（点ごとのクランプは禁止）。直線・閉路も逆投影後の曲率を考慮して分割し、上限で未達なら近似描画として記録する。切断された領域間は結ばない。

### 7.5 こいぬ座の専用配置

- 辞書順で端点を $\mathbf{a},\mathbf{b}$ とし、4.2の弧パラメータから中点 $\mathbf{c}=\mathbf{p}(\Omega/2)$、横軸 $\mathbf{u}=\mathbf{p}'(\Omega/2)$（単位接線）、縦軸 $\mathbf{v}=\mathbf{c}\times\mathbf{u}$ を得る。対蹠点の場合は $\mathbf{c}=\mathbf{t},\mathbf{u}=-\mathbf{a}$。同方向なら $\mathbf{c}=\mathbf{a}$ とし、7.2の基底生成規則を使う。
- $\Omega_{\rm disp}=\max(\Omega,0.25^\circ)$。$\Omega\ge0.25^\circ$ の場合、固定線画の基準点は恒星と一致する。近接・同方向の場合は最小表示サイズを優先し、厳密一致は要求しない。
- 投影は専用の `canis_arc` とし、論理座標の経度 $\lambda=(X-256)\Omega_{\rm disp}/256$、緯度 $\phi=(256-Y)\min(\Omega_{\rm disp}/256,\pi/768)$ を使用する。逆投影は7.3 Bの球面式を使用する。順投影は同節のλ,φを求めて $X=256+256\lambda/\Omega_{\rm disp}$、$Y=256-\phi/\min(\Omega_{\rm disp}/256,\pi/768)$ とする。有効領域内で有限、両端点が対蹠点でも横方向を一意に固定する。`bounds={cx:0,cy:0,size:2*Ω_disp}` を保存する。調整後の経度は[-π,π]、緯度は[-π/2,π/2]で線をクリップし、越境区間を結ばない。こいぬ座の判定に角距離による例外は設けない。

### 7.6 既存星座の配置

- 既存星座（`type: "existing"`）についても、7.2〜7.3 の自動アンカー算出アルゴリズムと同一の計算で初期 `AnchorData` を事前算出し、`existing-illustrations.v1.json` に焼き込んで保持する。
- 各既存星座の独自ベクター線画は、その算出済み投影枠（`512 × 512` 論理座標上の星座線位置）に合わせて制作・検品する。複数定義がある場合は定義ごとのアセットとアンカーを保持する。

---

## 8. 星座管理と複数星座の共存仕様

### 8.1 星座データスキーマ（`ConstellationRecord`）

```json
{
  "id": "01JEB8X9K2M4N6P8Q0R2S4T6V8",
  "name": "眠るきつね座",
  "motif": "体を丸めて眠っている狐",
  "type": "generated",
  "stars": ["hip:27989", "hip:32349", "hip:37279"],
  "edges": [
    ["hip:27989", "hip:32349"],
    ["hip:32349", "hip:37279"]
  ],
  "illustration": {
    "format": "vector-path-v1",
    "paths": [
      {"commands": [["M", 100, 200], ["L", 300, 250]]}
    ]
  },
  "anchor": {
    "projection": "aeqd",
    "center": [1, 0, 0],
    "basis_u": [0, 1, 0],
    "basis_v": [0, 0, 1],
    "bounds": {"cx": 0.0, "cy": 0.0, "size": 0.42},
    "scale": 1.0,
    "rotation": 0.0
  },
  "visible": true,
  "created_at": "2026-12-06T03:00:00.000Z",
  "parent_share_id": null,
  "source_share_id": null,
  "share_state": "PRIVATE",
  "share_id": null,
  "catalog_version": "hyg-v4.1-20261206",
  "schema_version": 2
}
```

- **識別子フォーマットの使い分け**：
  - ローカル保存レコードの `id`（`ConstellationRecord.id`）：26文字の Crockford Base32 形式 ULID（128ビット相当）。
  - サーバー通信・公開・レート制限・冪等性キー用識別子（`job_id`, `share_id`, `report_id`, `client_id`, `idempotency_key`）：22文字の正規 Base64URL（パディングなし、128ビット乱数）。
  - 秘密トークン（`job_token`, `delete_token`）：43文字の正規 Base64URL（パディングなし、256ビット乱数）。
- `schema_version`：2。`anchor.projection` は `aeqd | equirectangular | canis_arc`。例のアンカーは型説明用で、公開時は実グラフに対応するアンカーが必要。全数値は有限、基底は長さ1・相互直交（許容誤差 $10^{-6}$）かつ `u×v=c`、bounds.size は正かつ 2π 以下（aeqdは初期四隅条件も検証）、cx・cy は [-π,π]、scale は [0.25,4]、rotation は [-π,π) に正規化。恒星集合は正規化エッジ端点集合と一致する。
- `type`：`"existing" | "generated" | "canis_minor"`。
- `source_share_id`：取り込み元（なければnull）。`share_id` は最新の自分の公開IDを示すだけで、過去の公開は `share_tokens` の一覧から個別に停止できる。
- `share_state`：`"PRIVATE" | "PUBLISHING" | "PUBLISHED" | "SHARE_ERROR" | "REVOKED"`。

### 8.2 複数星座の共存と重畳ルール

- 同一の恒星・エッジ・領域に対して複数の星座を独立オブジェクトとして共存させる。
- **描画優先度**：同一レイヤー内では `created_at` の昇順（新しい星座が前面、同値はID昇順）で描画し、プレイヤーが「選択中」にしている星座のみ同一レイヤー内の最前面へ昇格させる。
- **重なり時の透明度調整**：いずれかの星座が選択中の場合、他の可視星座の星座絵は不透明度を `0.40`（標準 `0.80` の50%）へ下げ、選択中の星座を `0.90` で強調表示する。非選択時は全可視星座を `0.80` で表示する。
- **星座名ラベルの重なり制御**：選択中 → `created_at` 降順 → `id` 降順の優先度で画面矩形を配置し、既に配置済みのラベル矩形と交差する非選択ラベルは非表示にする。

### 8.3 生成済み星座の選択仕様

- **星空上からの選択**：4.5 の判定優先順位に従い、接続モードかつ接続開始点が未選択であり、かつポインター位置に恒星がヒットしなかった場合に限り、可視星座の描画線または星座線の選択距離内にヒットした星座候補を抽出する。
- **重複領域での選択切替**：ヒットした候補が複数ある場合、最前面の星座を選択状態にしつつ、画面下部に「重なり切替チップ（例：`‹ 1 / 3 眠るきつね座 ›`）」を表示し、前後の候補へワンタップで切り替えられるようにする。
- **星座一覧からの選択**：一覧から星座を選択すると、対象星座の描画範囲を含む方向・画角へカメラを滑らかに回転移動（全体が最大画角に収まらない場合は中心へ移動し全天図で確認可能とする）（`prefers-reduced-motion` 時は即時移動）し、その星座を選択状態にする。
- **選択解除**：選択中に星空の空白領域をタップ／クリック、選択パネルを閉じる、または新しい星座の接続開始点を選択した時点で自動的に選択状態を解除する。

### 8.4 ローカル保存（IndexedDB）

データベース名 `hoshimusubi_db`（バージョン `2`）に以下の4オブジェクトストアを作成する。

1. `constellations`（主キー：`id`、`created_at` 索引）：`ConstellationRecord` を保存。
2. `drafts`（主キー：`key`）：編集中グラフ（`key: "current_editor"`）および進行中ジョブ情報（`key: "active_job"`）を保存。
3. `share_tokens`（主キー：`share_id`）：公開済み星座の削除用秘密トークン（`delete_token`）と `published_at` を保存。
4. `pending_requests`（主キー：`key`）：送信前の要求ID、冪等性キー、秘密トークン、要求スナップショットを保存。生成用固定キー `generation:active` を `add` する原子的な排他を用い、共有は `share:<id>` を使用する。

初回保存時に `navigator.storage?.persist?.()` を要求する（拒否・非対応でも継続）。保存失敗は通知し、入力を消去しない。インポートはスキーマ・サイズ・件数を検証し、既存ID衝突時は新IDを採番する。秘密トークンを含むバックアップは警告付きの別操作とし、SNS出力には含めない。また、ローカル星座と秘密トークンの分離されたJSONファイルエクスポート／インポート機能を提供する。

### 8.5 星座一覧

生成済み星座を `created_at` 降順・同値時ID降順で一覧表示し、各項目に「表示・非表示トグル（`visible`）」「選択・視点移動」「星座絵調整（拡大縮小・回転）」「画像出力」「共有」「削除（確認ダイアログ付き）」を提供する。収集率や達成率は表示しない。

### 8.6 描画レイヤー（背面から前面）

1. 星空背景（`#080F20`）
2. 生成済み星座絵（非選択 → 選択中の順）
3. 恒星（`THREE.Points`）
4. 生成済み星座線（非選択 → 選択中の順）
5. 星座名ラベル（HTMLオーバーレイ、非選択 → 選択中の順）
6. 編集中の星座線
7. 選択ハイライト（開始点リング・ホバー対象）
8. 操作UI

---

## 9. SNS向け画像出力

### 9.1 基本方針

- クライアント側の Canvas 2D で専用レイアウトをオフスクリーン描画して PNG 出力する（サーバー通信不要）。
- 画像内の星図背景も同一の `AnchorData` と天球投影を用いて描き起こす。

### 9.2 星座カード仕様（`1200 × 1200 px`）

- **背景色**：`#080F20`、外枠線 `1px solid rgba(232, 216, 168, 0.35)`。
- **上部ヘッダー（`y: 0〜160 px`）**：中央揃えで星座名（`48px`、色 `#F3F0E8`）、サブタイトルにモチーフまたは赤経・赤緯（任意ON/OFF、`22px`、色 `#B5C1D2`）。
- **中央星図領域（`x: 160〜1040, y: 160〜1040`、`880 × 880 px`）**：恒星・星座線（`#94B7E8`）・星座絵（`#E8D8A8`）を描画。星座カードは全弧・変換後の絵を含む範囲を再計算し、余白を確保する。広域・こいぬ座専用投影は順逆変換に対応する。広域星座（`projection: "equirectangular"`）の場合は `880 × 440 px`（2:1）の枠内に全天図を収める。
- **下部フッター（`y: 1040〜1200 px`）**：
  - 左下：製品名 `星むすび / Hoshimusubi` とアクセスURL（共有済みなら `https://<domain>/s/<share_id>`、未共有ならトップURL、`20px`）。
  - 右下：データ帰属表記 `HYG v4.1 / David Nash; Stellarium contributors (CC BY-SA 4.0)`（**最小 `14px`、色 `#B5C1D2`**、視認性を必ず確保）。

帰属情報はアプリの `/credits` に出典URL、ライセンスURL、加工内容、固定版情報を記載し、配布データに同梱する。カード・OGP・縦長・比較画像すべてに読み取れる短縮帰属と `/credits` への導線を入れる。派生カタログ・星座線データはCC BY-SA 4.0で提供し、アプリコード・独自絵のライセンスと区別する。具体的なStellariumファイルの権利表示はビルド前に確認する。

### 9.3 Before / After 画像仕様（`1600 × 900 px`）

- 左右2ペイン構成（左 `x: 0〜800` に `Before` ラベル＋星空・星座線のみ、右 `x: 800〜1600` に `After` ラベル＋星空・星座線・星座絵・星座名）。
- 左右の星図フレームは同一サイズ（`720 × 720 px`）・同一投影・同一恒星配置とし、下部中央に製品名および帰属表記（`14px`）を配置する。

### 9.4 画像形式と OGP 軽量化仕様

| 出力種別 | 解像度 | 形式 | 用途・サイズ制限 |
|---|---|---|---|
| 星座カード | `1200 × 1200 px` | PNG | ローカル保存・SNS画像投稿用 |
| Before / After | `1600 × 900 px` | PNG | ローカル保存・SNS画像投稿用 |
| 縦長画像 | `1080 × 1920 px` | PNG | スマホ壁紙・ストーリーズ投稿用 |
| OGPプレビュー画像 | `1200 × 630 px` | PNG | サーバーアップロード専用（**上限 `256 KiB`**） |

- **OGP画像の 256 KiB 制限手順**：クライアントは `1200 × 630 px` で描画後、まず 256色インデックスカラーPNG（メディアンカット減色）へエンコードする。`256 KiB (262,144 bytes)` を超えた場合は `960 × 504 px`、それでも超える場合は `800 × 420 px` に縮小して再エンコードし、最後の縮小でも超過する場合は128色、64色、32色へ順に減色する。なお超過する場合は公開のみ失敗させ、PNG出力は維持する。

### 9.5 出力プレビュー画面と調整項目

出力前にプレビューを表示し、一時的な表示切り替えを許可する（元の `ConstellationRecord` は変更しない）：

- 表示フォーマット切替（星座カード / Before・After / 縦長）
- 星座絵の不透明度（`0% 〜 100%`）
- 星座線の表示 ON/OFF
- 主要恒星名の表示 ON/OFF
- 星座中心座標（赤経・赤緯）の表示 ON/OFF

### 9.6 SNS投稿・共有導線

- 画像ダウンロード（`<a download>` による PNG 保存）
- OS標準共有（`navigator.canShare?.({ files: [pngFile] })` が `true` の場合のみ `navigator.share` を実行）[R17]
- 投稿用テキストコピー（`navigator.clipboard.writeText`）
- 共有URLコピー

### 9.7 投稿用テキスト生成

生成AIを使用せず、以下の固定テンプレートで生成する（編集可能）：

```text
星を繋いだら「{name}」になりました。

#星むすび
{url}
```

（`{url}` は公開済みなら `https://<domain>/s/<share_id>`、未公開なら `https://<domain>/`）

---

## 10. 共有URLシステム

### 10.1 基本方針

- プレイヤーが明示的に「共有URLを発行する」を実行した場合のみ、公開サーバーへデータを登録する。
- 共有URLの閲覧時に生成AIは一切実行しない。

### 10.2 公開処理フロー

1. 公開内容・180日保持・第三者による保存や派生をプレビューし、ユーザーが確定する。
2. クライアントは `crypto.getRandomValues` で共有ID（128 bit）・削除トークン（256 bit）・冪等性キー（128 bit）を生成し、送信前に IndexedDB の `pending_requests` にスナップショットとともに永続化する。保存できなければ公開しない。
3. Turnstileの新鮮なトークンと、256 KiB以下のOGP画像を添えて `POST /api/shares` を送信する。削除トークンはAuthorizationヘッダーで送る。
4. サーバーはハッシュ化した秘密と、正規化した公開ペイロード・画像バイト列のダイジェストを保存する。新規公開は上限確認と同じD1トランザクションで行う。同一ID・キー・秘密・ダイジェストの再送は既存結果を返す。
5. クライアントは `share_tokens` と公開履歴に保存後、pendingを除去する。レスポンス消失時も同じ秘密を使用して再送する。秘密はレスポンスで返さず、ログへ記録しない。

### 10.3 URLルーティングと画面遷移

| パス | 挙動 |
|---|---|
| `/` | 通常の探索・編集・ローカル星空モード |
| `/s/<share_id>` | 共有星座の閲覧モード（SSRされたHTMLでOGPタグを返し、クライアント起動後に該当星座を復元・フォーカス） |

- **閲覧モードからの遷移導線**：
  - 「自分の星空に保存」：ローカルの IndexedDB にコピー保存し、通知トーストを表示。
  - 「この星座線を編集して作る」：エッジ集合を編集用グラフへ複製し、`parent_share_id` に元の `share_id` をセットしたうえで、`history.pushState(null, "", "/")` により通常編集モードへ遷移する。
  - 「新しく星をつなぐ（通常モードへ）」：閲覧対象を閉じ、`history.pushState(null, "", "/")` で通常モードへ遷移する。

### 10.4 公開データと非公開情報

公開レスポンスには `share_id`, `name`, `motif`, `type`, `stars`, `edges`, `illustration`, `anchor`, `published_at`, `parent_share_id`, `catalog_version`, `schema_version` のみを保存する。ユーザーの地理的位置、生のIPアドレス、端末識別情報、非公開のローカル星座は公開レスポンスに含めない。

`shares` の内部列（削除トークンハッシュ、冪等性キー、ダイジェスト、閲覧日）は公開レスポンスから明示的に除外する。IP・クライアント識別子は日次レート制限用のHMACのみ別表に保持し、公開データとは関連付けない。

### 10.5 公開データの不変性とリンクプレビュー

- 公開後にローカル側で `scale`・`rotation` 等を変更しても、公開済みデータには反映されない（再共有時は新しい `share_id` を発行）。
- `GET /s/:id` のHTMLレスポンスには以下の OGP メタタグをHTMLエスケープ済みで埋め込む [R16]：
  - `og:title`: `{name} - 星むすび`
  - `og:description`: `モチーフ：{motif}｜実在の星空を結んで生まれた星座`
  - `og:image`: `https://<domain>/api/shares/{share_id}/preview.png`
  - `og:url`: `https://<domain>/s/{share_id}`
  - `twitter:card`: `summary_large_image`

---

## 11. 共有星座の閲覧と派生生成

### 11.1 閲覧モード

- 共有URLから復元された星座を表示する専用モード。視点移動、拡大・縮小、星座線／星座絵の表示切替、画像出力、URL再共有が可能。閲覧者の操作でサーバー上の公開データは変化しない。

### 11.2 ローカル保存と派生生成

- 共有星座をローカル保存した場合、新しいローカル `id` を採番して `constellations` ストアへ追加する。公開元の削除権限を継承しない。`share_state=PRIVATE`, `share_id=null` とし、出典IDは `parent_share_id` とは別の `source_share_id` に記録する。
- 派生生成時は、共有星座の `edges` をエディタへ複製し、`parent_share_id` に元の `share_id` を引き継ぐ。エッジを1本に減らして生成した場合は 5.2 に従いこいぬ座となる。元の公開星座が削除されても派生星座の保持や閲覧には影響しない。

---

## 12. 公開データ管理・セキュリティ運用

### 12.1 削除権限と秘密トークン

- 公開前にクライアントで生成される 256ビットの `delete_token` の SHA-256 ハッシュ（16進文字列）をサーバー側に保存し、生トークンはクライアントの IndexedDB に保存する。
- 共有画面から `delete_token` をテキストコピー（またはバックアップJSON出力）できるようにする。本人確認手段がないためトークン再発行は行わない。

### 12.2 公開停止と自動期限切れ削除

- `DELETE /api/shares/:id` に `Authorization: Bearer <delete_token>` を付けて送信し、SHA-256 ハッシュが一致した場合、`shares` および `share_previews` から公開行と画像を同一トランザクションで物理削除する。ただし再送による復活を防ぐため、ID・キー・秘密ハッシュのみの失効記録を180日保持する。
- **保持期限**：最終の正常な閲覧（`GET /api/shares/:id` のみ、ただし User-Agent に `bot` / `crawler` / `spider` / `preview` / `facebookexternalhit` / `Twitterbot` / `Discordbot` / `Slackbot` を含むクローラアクセスは除外）から **180日間** 保持する。`last_accessed_date` は UTC 日付文字列（`YYYY-MM-DD`）で記録し、同日内の重複更新を行わない。
- **Cron Trigger**：毎日 `01:00 UTC` のCronで期限切れ公開・ジョブ・レート制限・失効記録・通報を索引付きの最大500件ずつ削除する。期限判定は取得時にも行い、Cron遅延で公開が復活しない。閲覧可能条件は `today_utc < last_accessed_date + 180 calendar days`。期限切れの公開も失効行を作成してから削除する。`daily_quota` は2日より古い行を削除する。通報は30日保持。閲覧日のUA判定は便宜的で、実ユーザーであることを保証しない。

### 12.3 通報・モデレーション

- 共有閲覧画面に「通報」ボタンを設け、`POST /api/shares/:id/report`（Turnstile検証＋クライアントIDあたり3件/日、IPあたり10件/日、全体100件/日制限）で理由コード（`SPAM` / `INAPPROPRIATE` / `COPYRIGHT` / `OTHER`）を受け付ける。
- 管理者は Wrangler CLI 経由で通常の失効処理と同じトランザクションを実行する。新規公開は規約確認を明示し、通報への対応を運用要件とする。クライアント生成のプレビュー画像は任意画像に置換可能であり、星図との同一性を保証しない。公開前に検査・通報・停止手順を試験する。形状の抽象性やモチーフ類似度の低さは削除対象としない。

---

## 13. 生成状態管理

### 13.1 状態と遷移

クライアント状態とサーバー状態を区別する。ローカルの0本・1本・既存一致にはサーバージョブを作成しない。

| クライアント | サーバー | 遷移・動作 |
|---|---|---|
| EDITING / RESOLVING | なし | 判定。ローカル成功なら保存へ、未知なら受付へ |
| SUBMITTING | なし／QUEUED | 送信中・応答不明時は同じID/秘密/キーで再送 |
| QUEUED | QUEUED | 待機中。キャンセル可能 |
| INTERPRETING | INTERPRETING | 推論・検証中。キャンセル可能 |
| RECHECK | 非終端または不明 | 通信切断・120秒待機終了。再照会のみ、自動再推論なし |
| COMPLETED | COMPLETED | IndexedDB保存成功後、草稿を消去して次の編集へ |
| ERROR | ERROR / EXPIRED | 草稿保持、明示操作で新ジョブ作成 |
| QUOTA_EXHAUSTED | なし／ERROR | 草稿保持。次の利用可能時に再試行 |
| EDITING | CANCELLED | キャンセル成功後、草稿を編集可能に戻す |

サーバーの状態遷移は `QUEUED→INTERPRETING→COMPLETED|ERROR|CANCELLED|EXPIRED` および `QUEUED→ERROR|CANCELLED|EXPIRED`。終端は不変。検証は INTERPRETING 内で行う。120秒はUI待機上限であって推論期限ではない。受付から300秒を超えたジョブは結果を採用しない。期限超過・キャンセル後にも外部推論が継続し得るため、実行中の計算資源・予約は返還しない。同時推論はキュー消費者の `max_concurrency=1` と1メッセージ1推論で制御し、DB上の有効アクティブジョブ（`QUEUED` または `INTERPRETING`）は実行中1件＋待機最大4件の計5件を上限とする。ただし提供元が呼出し終了後に内部処理を続ける場合の実同時数は保証しない。

### 13.2 受付・実行・キャンセル

- クライアントはジョブID（128bit）、ジョブ秘密（256bit）、冪等性キー（128bit）を事前生成し、要求スナップショットをIndexedDBに保存する。1端末1件の未解決ジョブ。別タブの競合はIndexedDBの原子的なロックレコードで防止する。
- D1で予約・ジョブ挿入を原子的に行う（15.3）。キューには `{job_id}` のみ送る。送信成功が不明ならジョブをQUEUEDのまま保持し、同じ受付の再送で再度enqueue可能とする。重複配信は条件付きUPDATEで排除する [R21]。
- 消費者は `status=QUEUED AND expires_at>now` の行を条件付きでINTERPRETINGへ更新し、変更1件の場合だけ推論を開始する。二重配信・キャンセル済み・期限切れはackして推論しない。日付が変わった受付はEXPIRED扱いとし、実行直前にも日付を確認する。
- 外部呼出し後は `status=INTERPRETING AND expires_at>now` の条件付きUPDATEでのみ結果を登録する。クラッシュ時に推論実行有無を確定できないため自動再実行しない。期限切れのまま安全に終了する。
- キャンセルは即時のUI操作とサーバー確定を区別する。通信失敗時はRECHECKへ移り、取消要求が確定するまで新規ジョブを送らない。COMPLETEDとの競合は先に確定した状態を返し、ユーザーが破棄を指定した場合は結果をローカル登録しない。
- 成功結果の保存はジョブID由来の固定ローカルID（ジョブIDの128ビット値を同一の26文字ULID表現へ変換したもの）をpendingに保持し、同一IDでupsertする。星座保存・草稿消去・pending除去を同一IndexedDB transactionで行う。再起動後は未解決ジョブを再照会する。

## 14. UI・ビジュアル設計

### 14.1 カラーパレットとレイアウト

- **カラー変数**：背景 `#080F20`、パネル面 `#121C2F`（背景透過 `rgba(18, 28, 47, 0.88)`）、主テキスト `#F3F0E8`、補助テキスト `#B5C1D2`、編集中星座線 `#A8C8FF`、保存済み星座線 `#94B7E8`、星座絵・フォーカス輪郭 `#E8D8A8`、エラー警告 `#F28B82`。
- **PCレイアウト（幅 `768px` 以上）**：左上ロゴ、右上表示切替トグル群（線・絵・星名）、下中央フローティング編集バー、右側に開閉可能な星座一覧ドロワー。
- **スマートフォンレイアウト（幅 `767px` 以下）**：画面下部に固定ツールバー（タップ領域最小 `44 × 44 CSS px`）、星座一覧・共有・調整パネルはボトムシートで表示。
- **アクセシビリティ**：全ボタンに `aria-label` とキーボードフォーカスリングを実装し、`prefers-reduced-motion: reduce` 時はカメラ遷移・フェード演出を `0ms` に短縮する。

### 14.2 生成完了演出

1. 確定した星座線を `300ms` 発光（`#FFFFFF` へ一瞬輝度上昇）させる。
2. 星座絵の不透明度を `0.0 → 0.90` へ `600ms` でフェードインさせる。
3. 星座名ラベルを表示し、選択状態パネル（調整・画像出力・共有ボタン）を展開する。

---

## 15. システム構成とデータベース設計

### 15.1 採用技術スタック

| レイヤー | 技術・設定 |
|---|---|
| フロントエンド | TypeScript 5.x, Vite, Three.js (WebGL 2), 素の HTML/CSS（UIフレームワーク不使用） |
| クライアント描画 | Three.js `Points` + 画面空間太線メッシュ、Canvas 2D（入力画像・SNS出力画像） |
| クライアント保存 | IndexedDB (`hoshimusubi_db`) |
| バックエンド | TypeScript, Cloudflare Workers Free, Wrangler |
| 静的アセット | Workers Static Assets（`assets-first`、`/api/*` と `/s/*` のみ Worker 実行）[R11] |
| データベース | Cloudflare D1 Free（単一DB `hoshimusubi-prod`）[R15] |
| キュー | Cloudflare Queues Free（`max_batch_size = 1`, `max_concurrency = 1`, `max_retries = 0`）[R12] |
| AI推論 | Workers AI Binding (`@cf/google/gemma-4-26b-a4b-it`) [R4] |
| Bot対策 | Cloudflare Turnstile Free（`POST /api/generations`, `POST /api/shares`, `POST /api/shares/:id/report` で検証）[R19] |

### 15.2 リクエスト容量・画像検証・CPU制限 [R10, R15]

- `Content-Length` は早期拒否にのみ使用し、ストリームの実受信バイト数でも上限を強制する。全体上限は生成 208 KiB、公開 416 KiB、通報 4 KiB。超過は413。生成PNGのデコード後上限128 KiB、補助JSON24 KiB、公開星座JSON64 KiB、OGP PNG256 KiB。Base64の膨張（4×ceil(n/3)）と付帯情報を含む値である。Base64は標準アルファベット・正規パディングのみ許容。圧縮ボディは受理しない。
- PNGは署名、IHDR長13、許容寸法（生成512×512、OGPは1200×630/960×504/800×420）、色タイプ・ビット深度、非インターレース、チャンク長・境界、CRC32、IDATとIENDの存在、IEND後の余剰なしを検証する。APNG・テキスト・外部参照等の不要チャンクは拒否する。PLTE/tRNSは必要時許可する。クライアントは対応エンコーダで正規化する。サーバーはピクセル展開を行わず、画像の意味・完全なデコード可能性は保証しない。画像はHTMLとして挿入せずPNGとしてのみ配信し、ブラウザデコード失敗時はテキスト表示へフォールバックする。
- スキーマ検証はサイズ制限後、配列の件数と型を検証し、未知キーを拒否する。全テキストをログに出さない。恒星ID照合用の静的索引はWorkers側でも利用する。外部APIの失敗を成功扱いしない。
- HTTP・Cron・QueueのCPU時間は別種の実行であり、I/O待機時間とCPU時間を混同しない。Freeの制限は公開前に実行種別ごとに実測確認する。最大サイズで10msを達成できない場合は画像上限の縮小、検証の効率化などを行い、セキュリティ検証の省略や有料化によって回避しない。

### 15.3 D1 データベーススキーマ（SQLite）

D1の単一書込DBを使用し、受付・上限予約・公開挿入は同一トランザクションで処理する。`DB.batch()` は順序付きの原子的なトランザクションである [R20]。次のDDLを初期migrationとする。日時はUTC、時刻はUnix秒を正とする。

```sql
CREATE TABLE daily_quota (
  utc_date TEXT PRIMARY KEY,
  reserved_count INTEGER NOT NULL DEFAULT 0 CHECK(reserved_count BETWEEN 0 AND 40),
  reserved_neurons INTEGER NOT NULL DEFAULT 0 CHECK(reserved_neurons BETWEEN 0 AND 8000),
  share_count INTEGER NOT NULL DEFAULT 0 CHECK(share_count BETWEEN 0 AND 50),
  report_count INTEGER NOT NULL DEFAULT 0 CHECK(report_count BETWEEN 0 AND 100)
);
CREATE TABLE rate_limits (
  bucket_key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK(count >= 0),
  max_count INTEGER NOT NULL CHECK(max_count > 0 AND count <= max_count),
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_rate_limits_expires ON rate_limits(expires_at);
CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY,
  job_token_hash TEXT NOT NULL,
  idempotency_key TEXT UNIQUE NOT NULL,
  request_hash TEXT NOT NULL,
  utc_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('QUEUED','INTERPRETING','COMPLETED','ERROR','CANCELLED','EXPIRED')),
  error_code TEXT,
  input_payload TEXT NOT NULL,
  result_payload TEXT,
  partial_payload TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK(expires_at = created_at + 300)
);
CREATE INDEX idx_jobs_status_expires ON jobs(status,expires_at);
CREATE INDEX idx_jobs_created ON jobs(created_at);
CREATE TABLE shares (
  share_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  delete_token_hash TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  published_at INTEGER NOT NULL,
  last_accessed_date TEXT NOT NULL
);
CREATE INDEX idx_shares_last_accessed ON shares(last_accessed_date);
CREATE TABLE share_previews (
  share_id TEXT PRIMARY KEY REFERENCES shares(share_id) ON DELETE CASCADE,
  image_blob BLOB NOT NULL CHECK(length(image_blob)<=262144)
);
CREATE TABLE revoked_shares (
  share_id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE NOT NULL,
  delete_token_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_revoked_expires ON revoked_shares(expires_at);
CREATE TABLE reports (
  report_id TEXT PRIMARY KEY,
  share_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK(reason IN ('SPAM','INAPPROPRIATE','COPYRIGHT','OTHER')),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_reports_share_id ON reports(share_id);
CREATE INDEX idx_reports_created ON reports(created_at);

-- INSERT前に動く上限制約。RAISE(ABORT)でbatch全体をロールバックする。
-- 有効アクティブジョブ（実行中1＋待機最大4＝合計5件）の上限を強制する。
CREATE TRIGGER jobs_capacity BEFORE INSERT ON jobs BEGIN
  SELECT CASE WHEN (SELECT count(*) FROM jobs
    WHERE status IN ('QUEUED','INTERPRETING') AND expires_at > NEW.created_at) >= 5
    THEN RAISE(ABORT,'BUSY') END;
END;
CREATE TRIGGER shares_capacity BEFORE INSERT ON shares BEGIN
  SELECT CASE WHEN (SELECT count(*) FROM shares) >= 500
    THEN RAISE(ABORT,'SHARE_CAPACITY') END;
  SELECT CASE WHEN EXISTS(SELECT 1 FROM revoked_shares
    WHERE share_id=NEW.share_id OR idempotency_key=NEW.idempotency_key)
    THEN RAISE(ABORT,'REVOKED') END;
END;
```

**受付アルゴリズム（生成・公開共通）**

1. 要求ID/冪等性キーで既存レコードを検索し、秘密ハッシュと要求ダイジェストが一致する場合に限って既存結果を返す。IDまたはキーだけ一致して内容が異なる場合は409、認可不一致は401。再送でTurnstileを再消費しない。期限切れのジョブは410。
2. 新規要求のみTurnstile検証とデータ検証を行う。`utc_date` はサーバー時刻を採用。生成はUTC 23:55以降の受付を停止する。
3. `batch` 内で日次行を `INSERT ... ON CONFLICT DO NOTHING`、日次値を `UPDATE ... SET reserved_count=reserved_count+1,reserved_neurons=reserved_neurons+200`（公開はshare_count、通報はreport_countを増加）、対応するIP・クライアント制限行を `INSERT ... ON CONFLICT(bucket_key) DO UPDATE SET count=count+1`、最後にjobsまたはshares＋preview（通報はreports）をINSERTする。制限はCHECK制約・triggerで拒否し、失敗したbatchの加算を残さない。単純な事前SELECTと別UPDATEでの上限確認は禁止。バケット上限・期限はサーバーのみが決める。
4. 一意制約で競合した場合は再度既存行を認可付きで照会し、同一要求なら再送として扱う。認可されない結果は返さない。異なる要求なら409。D1障害の場合は503とし、予約不明時にAIを実行しない。
5. ジョブはコミット後enqueueする。送信失敗・不明時はQUEUEDのまま再送を許容する。クライアントは同一要求の再送を1回/5秒以上の間隔で行う。QueueにはジョブIDのみ格納する（メッセージサイズ128 KB上限 [R22]）。同一要求を再送しても予約・推論を二重に行わない。

**期限・削除・テーブル行数カウント**：ジョブpayloadは完了・失敗・キャンセル・期限切れ時に空文字へ更新し、行は24時間保持。`GET`は期限を確認する。公開停止は失効行のINSERTと共有行DELETEを同じbatchで実行し、画像はCASCADEで消去する。`shares_capacity` トリガーは物理行数（`SELECT count(*) FROM shares`）で上限500件を強制するため、日次Cron（01:00 UTC）の期限切れ削除が実行されるまでの間、未削除の期限切れ行も500件枠に含めてカウントする。失効行は180日保持、クライアントの再送有効期間は24時間（ジョブは5分）。期限超過の同一要求は新規受付として自動再送しない。永久に同一IDの再利用を防ぐ保証はしない。

**容量**：最大公開500件×(64+256) KiB ≈156.25 MiB（索引等を除く）。日次40ジョブ・24時間保持、通報100件/日・30日保持を加味する。400 MBはダッシュボードで監視する運用停止閾値であり、各リクエストでDB物理サイズを厳密に判定する仕組みではない。D1自体のFree上限を最終防壁とする。全ての上限判定・予約失敗はfail closed。

## 16. API設計（詳細仕様）

### 16.1 共通契約

- HTTPS、同一オリジンのみ。JSONは`application/json`、UTF-8。`Authorization: Bearer <token>`（Base64URL 43文字、32バイト）、`Idempotency-Key`（Base64URL 22文字、16バイト）を使用する。ID・キーは正規Base64URL（22文字）、パディングなし。`client_id` は端末で生成した128ビット乱数（22文字 Base64URL、自己申告であり本人認証ではない）。
- 新規作成POSTはTurnstileトークンをbodyに含め、Siteverifyのsuccess、hostname、actionを照合する [R23]。トークンは短寿命・単回使用であり、認可済み同一要求の再送では再検証不要。生トークン・Authorizationは記録しない。
- 要求ダイジェストは検証済みデータをRFC 8785 [R25] に準拠した決定的JSONで正規化し、画像のデコード済みバイトのSHA-256を含めてSHA-256を計算する。Turnstileトークンは対象外。クライアントは同じスナップショット・秘密・キーを再送する。
- エラーは `{"error":{"code":"INVALID_INPUT","message":"入力を確認してください","retry_after_seconds":null}}`。429の場合は再試行可能時刻を推定できる場合のみRetry-Afterを付ける。400 INVALID_INPUT、401 UNAUTHORIZED、404 NOT_FOUND、409 CONFLICT、410 EXPIRED/REVOKED、413 PAYLOAD_TOO_LARGE、415 UNSUPPORTED_MEDIA_TYPE、429 QUOTA_EXHAUSTED/BUSY/SHARE_CAPACITY、503 SERVICE_UNAVAILABLE。プラットフォームの非JSONエラーもUIで扱う。
- 全JSONの未知キー、重複キー、非有限値、型不一致、サイズ超過を拒否する。公開IDの存在確認を除き、権限のないジョブの情報を返さない。共有の既存星座・こいぬ座判定はグラフからサーバーでも照合し、固定線画とアンカー（手動調整を除く）を検証する。新規生成のアンカーは7章の有限性・直交性・投影種別・bounds範囲を検証するが、全グラフの再投影による完全一致まではHTTP CPU制約上要求しない。生成由来を証明する署名は導入せず、公開データは外部投稿として扱う。

### 16.2 エンドポイント

| メソッド・パス | 認証 | 成功 |
|---|---|---|
| POST /api/generations | ジョブ秘密＋冪等性キー＋新規時Turnstile | 202 |
| GET /api/generations/:id | ジョブ秘密 | 200 |
| DELETE /api/generations/:id | ジョブ秘密 | 200 |
| POST /api/shares | 削除秘密＋冪等性キー＋新規時Turnstile | 201（再送200） |
| GET /api/shares/:id | なし | 200 |
| DELETE /api/shares/:id | 削除秘密 | 200 |
| POST /api/shares/:id/report | Turnstile | 201 |
| GET /s/:id | なし | 200 HTML |
| GET /api/shares/:id/preview.png | なし | 200 image/png |

### 16.3 生成API

`POST /api/generations` body（`retry_context` のみ省略可）：

```json
{"job_id":"<22文字Base64URL>","client_id":"<22文字Base64URL>","turnstile_token":"<token>","image_png_base64":"<PNG>","graph":{"total_stars":3,"total_edges":2,"stars":[{"id":"s001","x":0.2,"y":0.4},{"id":"s002","x":0.5,"y":0.7},{"id":"s003","x":0.8,"y":0.3}],"edges":[["s001","s002"],["s002","s003"]]},"retry_context":{"name":"山座","motif":"二つの峰を持つ山"}}
```

入力の件数・座標は6.3に従う。再試行コンテキストは名前・モチーフの型検証を行い、モデルにデータとして区切って提示する。再試行の結果名とモチーフはクライアント指定値に固定し、線画だけを採用する。外部ツールをモデルに与えない。

`202`: `{"job_id":"<22文字Base64URL>","status":"QUEUED","expires_at":1796520000}`。既存要求では現在状態を返す。秘密は事前生成のため応答に含めない。

`GET /api/generations/:id` およびキャンセル成功の `DELETE` は共通形式：

```json
{"job_id":"<22文字Base64URL>","status":"COMPLETED","error_code":null,"result":{"name":"山座","motif":"二つの峰を持つ山","illustration":{"format":"vector-path-v1","paths":[{"commands":[["M",100,300],["L",200,150],["L",280,300]]}]}},"partial":null,"expires_at":1796520000}
```

`status` は13章のサーバー状態。`result` はCOMPLETEDのみ非null、`partial` はERROR/INVALID_OUTPUTで有効なname・motifのみ取得できた場合に非null、`error_code` はERRORまたはEXPIRED時に設定する（INVALID_OUTPUT / MODEL_UNAVAILABLE / QUOTA_EXHAUSTED / QUEUE_FAILED / EXPIRED）。期限切れは410、認可不一致は401。キャンセル時に既に終端であればその状態を返す。ポーリングは最初の30秒は2秒間隔、その後5秒間隔、非表示時停止、復帰時即再照会。120秒でRECHECKへ移行。

### 16.4 公開API

`POST /api/shares` は `share_id`, `client_id`, `turnstile_token`, `constellation`, `preview_png_base64` の5キーを必須とする。`constellation` は8.1のローカル専用項目（id, visible, created_at, share_state, share_id, source_share_id）を除く `name,motif,type,stars,edges,illustration,anchor,parent_share_id,catalog_version,schema_version`。全グラフ・線画を検証する。既知カタログバージョンのみ受付。`parent_share_id` はnullまたは形式上有効な公開ID（22文字 Base64URL）で、元データが削除されていても受理する。

- `201`（再送200）：`{"share_id":"<22文字Base64URL>","share_url":"https://<domain>/s/<22文字Base64URL>","expires_in_days":180}`。削除秘密は返さない。
- `GET /api/shares/:id`：200、上記constellationに `share_id,published_at`（ISO 8601 UTC）を加えたもの。取得時に期限を検査し、当日未更新かつ期限内・未削除の場合のみ閲覧日を条件付き更新する。更新失敗でも期限内の読み取りは許容する。
- `DELETE /api/shares/:id`：200 `{"share_id":"<22文字Base64URL>","status":"REVOKED"}`。同じ秘密の再送は失効行がある限り200。異なる秘密は401、未知IDは404。
- `POST /api/shares/:id/report`：bodyは `client_id,turnstile_token,reason` のみ。reasonは12.3の列挙値。201 `{"report_id":"<22文字Base64URL>"}`。期限切れ・不存在は404/410。
- `GET /s/:id`：期限内のみOGP付きHTML、消失時404、失効行が残る場合または期限切れ410。OGP・HTMLに名称等を挿入する際は属性・テキストの文脈に応じエスケープする。
- `GET /api/shares/:id/preview.png`：期限内の画像BLOBを `Content-Type: image/png`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` で返す。公開停止後は404/410。全APIと共有HTMLもno-store。HTMLにはCSP（自オリジンとTurnstileに必要な送信先・frame・scriptのみ許可、object-src none、base-uri none）、Referrer-Policy: no-referrerを付与する。外部サービス・第三者の保存やキャッシュは消去できない。

### 16.5 ローカル型とサーバー検証の共有

TypeScriptの共通モジュールにStarID、Edge、Graph、VectorPath、AnchorData、ConstellationRecord、PublicConstellation、JobStatus、ApiErrorを定義し、コンパイル時型だけに依存せずランタイム検証する。`stars` は端点から再計算し、ソート済みエッジ（各端点昇順、エッジ全体も昇順）を使用する。v0.8以前は未公開仕様として扱うため旧スキーマの公開互換は初回リリースの必須条件としない。試作の旧ローカルデータは上書きせずエクスポート可能とし、移行できない場合はその旨を通知する。初回リリース以降の公開スキーマは旧版レンダラーを保持する。

## 17. 非機能要件・コスト安全設計

### 17.1 パフォーマンス目標

| 項目 | 目標値（19.2 公開基準） |
|---|---|
| PC 描画フレームレート | 中央値 `60 FPS`を目標、5パーセンタイル `50 FPS`以上 |
| スマートフォン描画フレームレート | 中央値 `30 FPS` 以上 |
| 既存星座・こいぬ座判定 | `100 ms` 以内 |
| Workers CPU 時間（全エンドポイント） | `10 ms` 以内（Workers Free 制限）[R10] |
| AI 生成待機タイムアウト | `120 秒`（超過時は再照会ボタンへ切替） |

### 17.2 無料枠上限とハードストップ設定 [R5, R10, R12, R15, R24]

| リソース | Free上限（提供元） | アプリ制約 |
|---|---|---|
| Workers AI | 10,000 Neurons/日 | 40受付/日、200 Neurons/受付の保守的予約（8,000/日） |
| Workers HTTP | 100,000要求/日 | 提供元ハード上限。全動的要求のD1書込カウンタは設けない |
| Queues | 10,000操作/日 | 受付40件/日、再送・重複は抑制、実操作を監視 |
| D1 | 500 MB/DB、日次500万行読取・10万行書込（アカウント単位） | 公開500件（物理行数上限）、400 MBは監視停止閾値、索引付きクエリと同日閲覧更新抑制 |
| 生成受付 | — | client 3、IP 10、全体40/日（同時アクティブ上限：実行1＋待機最大4＝計5件） |
| 公開受付 | — | client 5、IP 20、全体50/日 |
| 通報受付 | — | client 3、IP 10、全体100/日 |

生成推論は入力8,192トークン相当を概算予算の仮定、出力4,096トークンをAPI指定上限とし、公式単価（入力9,091・出力27,273 Neurons/百万トークン）で約186.2 Neurons、200を予約する。画像トークン、推論内部トークン、サーバー側テンプレート等の実消費が上限内であることは未確認。入力の補助JSON・画像を有界とし、実測で上限超過が確認された場合は予約単位を引き上げて件数を減らす。推論開始前のUTC日付を確認し、日跨ぎは予約上限の厳密な保証外。23:55以降の受付・実行開始を停止し、未実行ジョブは期限切れにする。利用回数は試行単位であり成功数ではない。予約は失敗・キャンセルでも返還しない。

200 Neuronsはアプリの概算予約であり課金上の厳密な上限ではない。**0円の保証はFreeプラン固定と提供元の超過拒否を最終防壁とする**。AI、D1、Queues、Workersの無料上限到達時は対象APIが失敗し得る。静的アセットの直接配信を独立させ、動的API停止・D1停止・AI停止時にも、ローカル操作・固定星座・既存保存・画像出力を利用可能にする。共有閲覧が必ず継続するとは保証しない。有料プラン・有料フォールバック・クレジット購入を禁止する。無料条件変更時は該当機能を無効化する。

IP・clientのレート制限はサーバー秘密鍵によるHMAC-SHA256（UTC日付、用途、値を区切って入力）でバケット化する。IPは提供元が設定する信頼可能な接続情報のみを使用し、生IPを保存しない。端末ID変更や共有IPを完全には識別できないため全体枠を必須とする。日次枠は他の同一アカウントの利用と共有されることを運用上明記する。

### 17.3 セキュリティ・データ互換性

- 外部APIキー・HMACソルトは Cloudflare Workers Secrets に格納し、クライアントバンドルへ含めない。
- 共有API・公開画像には `Cache-Control: no-store` および `X-Content-Type-Options: nosniff` を付与し、自サービスの通常のキャッシュ再利用を抑止する。SNS等の外部キャッシュ消去は保証しない。
- `catalog_version` は固定カタログと資産のマニフェストIDとし、旧共有の再現性確保のため旧座標・旧線定義を保存する。単なるIDマッピングで座標が変わる場合は再現性を保証できない。旧データが欠落した場合は復元不能を明示し、黙って別星を使わない。

---

## 18. 実装範囲とマイルストーン

### 18.1 必須機能

- **Milestone 1（コア体験・画像出力）**：`CORE-01`（恒星描画）、`CORE-02`（全天探索）、`CORE-03`（線作成・個別削除・Undo）、`CORE-04`（既存星座判定）、`CORE-05`（こいぬ座特例）、`CORE-06`（Gemma 4 線画生成）、`CORE-07`（天球空間配置・手動調整）、`CORE-08`（IndexedDB保存・重畳管理）、`CORE-09`（無料枠管理・厳格検証）、`SHR-01`（星座カードPNG）、`SHR-02`（Before/After PNG）、`SHR-03`（投稿テキスト）。
- **Milestone 2（共有URL・派生生成）**：`SHR-04`（共有URL発行）、`SHR-05`（共有復元）、`SHR-06`（派生生成）、`SHR-07`（秘密トークン削除）、`SHR-08`（OGPリンクプレビュー）。

### 18.2 実装範囲外

得点・ランキング・品質採点、ミッション・実績、収集達成率、神話長文生成、リアルタイムマルチプレイヤー、AR観測、観測日時シミュレーション、ゲーム内SNS機能、専用ラスター画像生成AI、有料課金運用。

---

## 19. 受入基準および公開ゲート

### 19.1 機能受入基準

1. **星空・編集**：全天回転・ズーム、連続結線、自己ループ・重複エッジ拒否、削除モードでの個別削除、非連結グラフ受理、リセット後Undo復元、タッチドラッグ誤爆防止、恒星タップの優先判定がすべて仕様通りに動作すること。
2. **判定・生成・重畳**：0本で非生成、任意2星（既存星座の1本線含む）でこいぬ座、既存星座の完全一致（順序不問）、未知形状でのAI生成、同一グラフからの複数独立生成、重なり切替チップと選択解除時の透明度復帰、失敗時モチーフ保持、不正命令ブロック、枠不足時のローカル機能継続がすべて動作すること。
3. **画像出力・共有**：星座カード・Before/After・縦長PNGのローカル生成（CC BY-SA帰属表記14px以上含む）、256 KiB以下へのOGP減色圧縮、共有URLからの別端末復元、派生生成の独立性、秘密トークンによる削除と削除後のアクセス不能、OGP HTML出力がすべて動作すること。

### 19.2 公開前技術検証ゲート

| 検証領域 | 合格基準 |
|---|---|
| データ・素材 | HYG v4.1 と Stellarium modern の全HIP解決完了。照合対象星座およびこいぬ座の `vector-path-v1` 全種検品完了。 |
| AI線画品質 | 7形状群×4例（計28入力）に対し、26件以上で初回スキーマ検証合格、24件以上で人間が名称と線画の対応を認識可能。 |
| 応答・予算実測 | 28試行で消費Neurons・トークン数・処理時間（p95 $\le 120$ 秒）を実測記録し、日次上限 `40` 件と200 Neurons予約の妥当性を確認（1件でも予約超過する場合は予約増加・件数削減後に再測定）。推論APIの実効パラメータと画像同時入力を確認する。 |
| 投影数学 | 極・対蹠点・RA=0/360境界・150度超・同位置・非連結の単体テストで `NaN` ゼロ、全投影の有効領域における方向ベクトル往復誤差 $\le 10^{-6}\text{ rad}$。 |
| 描画性能 | 画面に100星座・各最大128命令の重畳状態でPC中央値 `60 FPS`を目標（5パーセンタイル50以上）、スマホ中央値 `30 FPS` 以上を達成。 |
| Workers CPU時間 | 最大ペイロード（公開416 KiB・生成208 KiB）および Turnstile 検証を含むリクエストが Workers Free `10 ms` CPU制限内で完了。 |
| 課金・セキュリティ | Freeプラン固定（有料フォールバックなし）、XSS文字列無害化、改ざんトークン拒否、レート制限動作を確認。 |

---

### 19.3 回帰・競合・異常系の追加試験

| ID | 試験 | 合格条件 |
|---|---|---|
| GEO-01 | 円筒図法の北極・赤道・南極、経度境界 | Y=128/256/384。継ぎ目を跨ぐ弧が画面中央を横断しない |
| GEO-02 | 対蹠・近対蹠・同方向、天の極 | 基底有限・直交・単位長。任意1本でこいぬ座。近接以外で基準点が恒星と一致 |
| GEO-03 | 最大拡大4倍・回転、曲線・長い直線 | 有効域外はクリップ、意図しない折り返しなし。分割頂点上限を守る |
| GEO-04 | 球面最大角距離の計算 | 解析解と高密度サンプリングが一致（サンプル誤差を考慮）、同方向・対蹠でNaNなし |
| AI-01 | 0/1本、既存一致、未知、512エッジ | 既存・1本はAIなし、未知は全線画像＋上限内の構造化入力 |
| AI-02 | C命令、M/Zのみ、未知キー、非有限値、制御文字、129命令、フェンス外自然文混入 | 全件拒否（単一JSONコードフェンスのみ許容）。破損した出力を保存・描画しない |
| AI-03 | 有効name/motif＋無効線画、再試行 | partial返却、再試行で名前・モチーフ保持、受付枠を1件消費 |
| DB-01 | 最終1枠に20件の同時POST | 高々1件成功。拒否分の予約なし |
| DB-02 | 同一POST並列、応答消失、Turnstile使用済み | 同一結果を認可付きで取得。予約1回、推論最大1回、削除権限紛失なし |
| DB-03 | Queue重複・enqueue失敗・実行中クラッシュ | 二重推論なし。失敗時は期限切れまたは明示再試行 |
| DB-04 | cancel/complete競合、5分期限、UTC境界 | 終端が上書きされない。期限超過結果を採用しない |
| API-01 | 128 KiB/256 KiB PNG、上限超過、壊れたCRC | 許容サイズ受理、超過413、異常PNG拒否。最大要求でCPUゲートを満たす |
| API-02 | 他者秘密、改変ID、同キー別payload、期限切れ | 401/409/410等。秘密・他者結果が漏れない |
| SHARE-01 | 削除と再送競合、失効画像、Cron停止時の500件上限 | 公開・画像取得不可。失効記録期間内の再送復活なし。Cron削除前の期限切れ行も物理行数500件枠に含めて制御 |
| SHARE-02 | 元星座の削除、派生、複数回公開 | 独立データ保持、過去公開も個別停止可能 |
| LOCAL-01 | IndexedDB容量不足、別タブ、再読み込み | 草稿保持、二重登録防止、同じジョブ照会で復旧 |
| FREE-01 | AI/D1/Queue/Workersの上限・停止を個別模擬 | 自動課金なし、静的・ローカル機能維持、動的エラーを表示 |
| UX-01 | ドラッグ後元の位置で離す、pinch、pointercancel | 誤結線なし |
| LIC-01 | 全配布物・SNS出力・出典ページ | 帰属・ライセンス・加工表記確認。未許諾素材があれば公開不可 |

## 20. 実装計画（確定タスク順）

1. **Phase 1（データと星空・エディタ）**：HYG/Stellarium変換スクリプト作成 → Three.js 天球・シェーダー描画 → 接続/削除モード・ヒットテスト・Undo実装。
2. **Phase 2（判定と空間配置）**：既存星座照合・こいぬ座特例 → `aeqd` / `equirectangular` / `canis_arc` 投影・逆投影 → de Casteljau 曲線分割描画。
3. **Phase 3（AIバックエンド接続）**：D1マイグレーション・Queue設定・Turnstile検証 → Gemma 4 推論・`Vector Validator` → ポーリング・キャンセル・枠管理実装。
4. **Phase 4（保存・重畳・画像出力 / Milestone 1）**：IndexedDB 4ストア実装 → 重畳透明度・切替チップ・手動調整 → Canvas 2D 星座カード・Before/After・256 KiB OGP圧縮。
5. **Phase 5（共有・派生 / Milestone 2）**：`POST/GET/DELETE /api/shares`・`GET /s/:id` OGP SSR → 閲覧モード・ローカル取込・派生生成 → 180日Cron削除・通報機能。
6. **Phase 6（公開ゲート検証）**：19.2 の全項目測定・検品完了後に一般公開。

---

## 付録A. 根拠資料

v0.8の根拠資料を継承。v0.9ではR4・R5・R7・R10・R11・R12・R15およびR20〜R24の関連記述を再照合した。全リンク・素材ライセンスの再検証を完了したとはしない。

| ID | 資料 | 参照箇所・用途 |
|---|---|---|
| R1 | [Astronexus, HYG v4.1 README](https://github.com/astronexus/HYG-Database/blob/main/hyg/README.md) | カタログ・フィールド・CC BY-SA 4.0 |
| R2 | [Stellarium modern description](https://github.com/Stellarium/stellarium/blob/master/skycultures/modern/description.md), [sky culture format](https://github.com/Stellarium/stellarium/blob/master/guide/ch_skycultures.tex) | テキスト・データのライセンス、HIP結線形式 |
| R3 | [IAU, The Constellations](https://iauarchive.eso.org/public/themes/constellations/) | 88天域、公式結線図はない |
| R4 | [Cloudflare, Gemma 4 26B A4B IT](https://developers.cloudflare.com/workers-ai/models/gemma-4-26b-a4b-it/) | 画像入力、API、生成パラメータ |
| R5 | [Cloudflare Workers AI Pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) | 10,000 Neurons/日、モデル単価、リセット |
| R6 | [Cloudflare, Select models now require the Workers Paid plan, 2026-07-28](https://developers.cloudflare.com/changelog/post/2026-07-28-models-require-workers-paid/) | Gemma 4はFreeで継続利用可能と明記 |
| R7 | [Cloudflare Workers AI JSON Mode](https://developers.cloudflare.com/workers-ai/features/json-mode/) | 構造化出力と制限 |
| R8 | [PROJ, Azimuthal Equidistant](https://proj.org/en/stable/operations/projections/aeqd.html) | 球面の正距方位図法・逆投影 |
| R9 | [Three.js WebGLRenderer](https://threejs.org/docs/pages/WebGLRenderer) | WebGL 2描画 |
| R10 | [Cloudflare Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) | 無料HTTP CPU・要求上限 |
| R11 | [Workers Static Assets Billing and Limitations](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/), [Routing](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) | 静的配信・動的ルート分離 |
| R12 | [Queues Pricing](https://developers.cloudflare.com/queues/platform/pricing/), [Configuration](https://developers.cloudflare.com/queues/configuration/configure-queues/) | 無料操作枠、バッチ・同時処理・再試行設定 |
| R13 | [Rodriguez et al., StarVector: Generating Scalable Vector Graphics Code from Images and Text, CVPR 2025](https://arxiv.org/abs/2312.11556) | マルチモーダルSVG生成 |
| R14 | [Wu, Su, Liao, Chat2SVG: Vector Graphics Generation with Large Language Models and Image Diffusion Models, CVPR 2025](https://arxiv.org/abs/2411.16602), [project](https://chat2svg.github.io/) | プリミティブによるSVG構成と複雑形状の課題 |
| R15 | [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/), [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/) | 無料DB容量・行上限・BLOB制約 |
| R16 | [Open Graph protocol](https://ogp.me/) | SNSプレビューのメタデータ規約 |
| R17 | [MDN Web Share API](https://developer.mozilla.org/en-US/docs/Web/API/Web_Share_API), [Canvas toBlob](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob) | ファイル共有とPNG出力 |
| R18 | [Bucur, D. (2022). The network signature of constellation line figures. PLOS ONE 17, e0272270](https://doi.org/10.1371/journal.pone.0272270), [HTML本文](https://pmc.ncbi.nlm.nih.gov/articles/PMC9333327/) | 星座線のグラフ・空間的特徴、文化間差異 |
| R19 | [Cloudflare Turnstile plans](https://developers.cloudflare.com/turnstile/plans/) | 無料の不正利用対策 |
| R20 | [D1 batch / SQL transactions](https://developers.cloudflare.com/d1/sql-api/sql-statements/), [D1 binding](https://developers.cloudflare.com/d1/worker-api/d1-database/) | 原子的batch |
| R21 | [Queues delivery guarantees](https://developers.cloudflare.com/queues/reference/delivery-guarantees/) | at-least-once配送、重複処理防止 |
| R22 | [Queues limits](https://developers.cloudflare.com/queues/platform/limits/) | メッセージ128 KB、Free保持制約 |
| R23 | [Turnstile server-side validation](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/) | Siteverify、単回利用 |
| R24 | [D1 release notes](https://developers.cloudflare.com/d1/platform/release-notes/), [D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/) | 無料日次行数制限の強制 |
| R25 | [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) | JSONの決定的正規化 |

---

## 付録B. v0.8〜v0.91レビュー記録

重大度はP0＝公開・実装を阻害する矛盾、P1＝境界条件または安全性の欠陥、P2＝明確化・運用品質。下記は仕様レビューで発見した事項であり、稼働サービスで障害を再現したとの主張ではない。

| ID | 重大度 | 対象箇所 | 問題 | 修正内容 |
|---|---|---|---|---|
| B01 | P0 | 7.3B | 緯度式が中央帯と不一致、逆投影で高緯度欠落 | 係数修正・継ぎ目処理 |
| B02 | P0 | 7.5 | 対蹠点で中心と横軸が同一、基底退化 | 中点の接線を使用 |
| B03 | P1 | 7.5 | 最小角でも厳密一致と主張 | 近接例外を明示 |
| B04 | P0 | 7.2 | 対蹠・同方向を一般SLERPで評価すると除算不安定 | 解析内積最小化の分岐 |
| B05 | P1 | 7.2 | 極付近で固定軸が接平面に直交しない | 接平面へ再射影 |
| B06 | P1 | 7.4 | 拡大・回転で投影有効域外へ折返し | クリッピングと分割 |
| B07 | P1 | 7.3B | 経度継ぎ目で誤った長大線 | 分割・アンラップ |
| B08 | P1 | 7.5 | 長大こいぬ座の正距方位四隅が有効域外 | 専用弧投影 |
| B09 | P0 | 6.4/6.5 | Cを禁止しつつ検証器が許可 | M/L/Q/Zに統一 |
| B10 | P0 | 6.4 | strict JSON Schema保証を想定、共通対応モデル一覧に不整合 | JSON要求と独立検証、実測ゲート |
| B11 | P1 | 6.5 | 名前末尾、未知キー、退化パス、パス命令数の制約漏れ | スキーマと意味検証を統一 |
| B12 | P1 | 6.3 | 辺のみ上限、頂点無制限 | 全体と補助入力に上限 |
| B13 | P0 | 15.2/16 | 16 KiBの生成bodyに128 KiB PNG、64 KiB公開bodyに256 KiB PNGは入らない | Base64込み全体上限 |
| B14 | P1 | 15.2 | PNG先頭24バイトのみで画像形式を保証できない | 構造・CRC検証、残存リスク明示 |
| B15 | P0 | 10/12/16 | 秘密を応答で初回発行、応答消失時の復旧不能 | クライアント事前生成・永続化 |
| B16 | P0 | 16 | 冪等性キーのbody/header不一致、キーだけで結果返却は危険 | ヘッダー統一・秘密・digest照合 |
| B17 | P0 | 13/15/17 | 上限確認と予約の原子性なし | D1 batch、CHECK、trigger |
| B18 | P0 | 13 | Queue重複配信・DB commit/enqueue間の障害 | 条件付きclaim、IDのみ配送、再送 |
| B19 | P1 | 13/16 | 状態集合・期限・通信タイムアウト不一致 | UIとサーバー状態を分離 |
| B20 | P1 | 13 | cancel後の遅着・complete競合、予約返還の曖昧さ | 終端不変、予約非返還 |
| B21 | P1 | 6.6/16 | partial返却契約なし | partialフィールド |
| B22 | P1 | 17 | 200 Neuronsが絶対上限のように扱われる | 概算予約と提供元ハード停止を区別 |
| B23 | P1 | 17 | 80,000動的要求カウンタの実装なし、D1行制限欠落 | カウンタ撤廃・公式制限と監視 |
| B24 | P1 | 12/15 | 閲覧日列不一致、期限切れがCron依存 | 同名列・取得時の期限判定 |
| B25 | P1 | 12 | 物理削除／論理削除の選択が未確定 | 物理削除＋失効記録 |
| B26 | P1 | 10/11 | 取り込み後の共有ID・削除権限、複数公開の扱い不明 | 独立ID・出典・トークン一覧 |
| B27 | P1 | 8 | 保存失敗・別タブ・再読込時の二重生成 | pending、原子的保存、再照会 |
| B28 | P1 | 4.5 | ドラッグ後に戻るとタップ誤認識、背面ヒット | 最大移動量・クリップ・gesture抑制 |
| B29 | P1 | 9.4 | 縮小のみで256 KiB保証不可 | 減色と失敗分岐 |
| B30 | P1 | 3/9 | 欠損色とLUTが不一致、帰属表記不足 | 中性色指数統一、creditsとライセンス |
| B31 | P1 | 12/17 | no-storeによる外部キャッシュ削除保証の誤認 | 外部コピー非保証 |
| B32 | P1 | 16 | APIの成功例のみで全状態・認可・拒否契約が不足 | 共通契約、全endpoint、エラー |
| B33 | P2 | 19 | 節番号不連続、境界条件試験不足 | 19.2、19.3回帰試験 |
| B34 | P1 | 10/15 | クライアント作成プレビューの画像改変を防げない | 外部投稿として明示、通報・停止・検査 |
| B35 | P1 | 17 | カタログIDマッピングだけでは過去座標を再現できない | 旧版保持・復元不能明示 |
| B36 | P2 | 8.1/13.2/16 | ULID（26文字）とBase64URL（22文字）のID形式表記の混在 | ローカルIDは26文字ULID、API・DB識別子は22文字Base64URLに統一明記 |
| B37 | P2 | 6.4/19.3 | LLM応答のMarkdownコードフェンス除去ルールが未規定 | 単一JSONコードフェンスのみ除去し、フェンス外自然文混入は拒否する仕様を明記 |
| B38 | P2 | 13.1/15.3/17.2 | 同時実行数（1）とDBアクティブ上限（5）、および期限切れ共有行の500件カウント仕様の補足 | 実行1＋待機最大4＝計5件、およびCron削除前の期限切れ行も物理行数500件に含める旨を明記 |

### 残存リスクと実装着手条件

- これは仕様の静的レビューであり、Gemma 4の実生成品質、Workers CPU、実アカウント無料枠、恒星データの全HIP解決、既存線画全種の制作・ライセンス、端末性能は未実証。公開前ゲートは省略不可。
- 無認証公開は匿名の悪用を完全には防げない。Turnstile、上限、通報は軽減策。クライアント生成プレビューは公開投稿として扱い、対応運用が不能なら公開機能を無効化する。
- 512エッジ、500ローカル星座、200 Neurons予約、公開失効記録180日、クライアント生成秘密、`canis_arc` は今回の設計判断であり、ユーザーが明示指定した値ではない。形状・距離による生成拒否、得点、課金は導入していない。

### 静的・局所検証の結果（v0.9〜v0.91作成時）

- 本文DDLをPython標準SQLiteのメモリDBで実行し、日次40件/8,000 Neurons制約の超過時ロールバック、最大5アクティブジョブ、条件付きclaimの重複拒否、共有画像CASCADE削除と失効済みID再挿入拒否を確認した。D1実環境での並行アクセスや課金挙動は未試験。
- JSON SchemaをDraft 2020-12検証器で読み込み、正常なM/L線画の受理とC命令の拒否を確認した。意味制約の実装は未作成。
- 回転済み正距円筒図法の固定基底でランダムな球面方向10,000点を往復し、最大角誤差 6.353e-15 rad。こいぬ座の0.25°・通常・近対蹠・対蹠の5角距離における両基準点の最大方向ベクトル誤差 0.000e+00。描画器・全投影実装の試験ではない。
- Markdown内のJSONコードブロックは構文解析可能、コードフェンスは閉じていることを確認した。
