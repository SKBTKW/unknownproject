# AoT 開発プロトコル ＆ ガードレール仕様書 (AGENTS.md)

本ドキュメントは、リポジトリにおける安全な協調開発、Git 事故の抑止、アーキテクチャ整合性の維持、および AI の自律暴走を防ぐための絶対遵守プロトコルである。

---

## 1. 🛡️ 絶対安全規則 (Absolute Safety Rules - MUST)

いかなる場合も例外なく厳守しなければならない最上位の規則。

1. **ユーザー明示承認なき Git Push の絶対禁止 (MUST)**:
   - 事前に変更内容（ブランチ名、コミットメッセージ案、差分概要）を提示し、ユーザーからの明示的な承認（「push」等の文字列を含む指示）を得るまで、いかなる理由があっても `git push` コマンドを発行してはならない。
2. **破壊的 Git 同期コマンドの禁止 (MUST)**:
   - 未確認状態での無条件な `git pull`、`git reset --hard`、`git rebase`、`git merge` の実行を禁止する。
3. **ユーザー所有未コミット資産の保護 (MUST)**:
   - ワーキングツリー上に存在する未コミット差分（`game/images/crisis.png` やユーザー作業中のファイル）を、勝手な stash、checkout、reset、上書きによって破棄・改変してはならない。
4. **虚偽・パターン推測報告の絶対禁止 (MUST)**:
   - 未検証の動作を「確認済み」と報告したり、架空のコミットハッシュや実行結果を捏造して報告することを禁止する。検証不能な項目は「未検証」と明示しなければならない。

---

## 2. 🌿 Git 運用プロトコル (Git Preflight & Workflow)

作業開始時、およびブランチ操作時の安全手順。

### 2.1 作業開始前 Git Preflight シーケンス
コードや仕様を読み込み・作業を開始する際は、**無条件な `git pull` を行わず**、必ず以下のシーケンスで状態を確認する。
1. `git status` ＆ `git diff`: 作業対象ブランチ、および未コミット差分（`crisis.png` 等）の有無を確認する。
2. `git fetch origin <branch>`: リモートの最新リビジョン情報を安全に取得する（ワーキングツリーは変更しない）。
3. `git status -uno`: local と remote の関係（up to date / ahead / behind / diverged）を確認する。
   - **DIRECT**: 同名 `origin/<branch>` に対する behind / diverged は STOP。勝手に pull や rebase をしない。
   - **ISOLATED**: 記録したtarget基点の不一致は既存の厳格ルールどおり STOP。
   - **TASK**: `origin/<target>` の前進は `TARGET_DRIFT` として記録し、通常作業は CONTINUE。自動 pull / merge / rebase はしない。同名 `origin/aot-task/...` がlocal TASKに含まれない更新は `REMOTE_TASK_DRIFT` として STOP。記録基点がtarget履歴から失われた `BASE_REWRITE` も STOP。
4. ユーザーが承認した**統合先ブランチ**を `aot.authorizedBranch` として記録する。TASK/ISOLATEDでは、worktreeごとに異なる統合先を安全に扱うため、`extensions.worktreeConfig=true` を確認してから `git config --worktree aot.authorizedBranch <target>` を使用する。DIRECTでもworktree固有設定を利用できる場合は同方式を優先する。
   - `aot.authorizedBranch` は **TASKブランチ名ではなく統合先**（例: `AoT261110`）である。TASKの実作業ブランチは別の `aot.authorizedTaskBranch` に記録する。
   - 共有設定の `aot.authorizedBranch=main` が新しいworktreeに継承されても、最新のユーザー承認が `AoT261110` なら、当該TASK worktree内で `aot.authorizedBranch=AoT261110` をworktree-localに記録する。共有設定や他worktreeの値は変更しない。
   - 設定の新規作成・変更は、ユーザーが統合先と作業TASKを明示的に承認している場合に限る。承認のないブランチを認可するために値を書き換えてはならない。
   - `git config --show-origin --show-scope --get-all aot.authorizedBranch` 等で設定の出所・有効値を検証する。
5. ファイル編集前に `python scratch/pre_write_linter.py` を実行する。`GIT001` が出た場合は作業を停止し、現在ブランチ・認可設定・基点SHA・upstreamを照合する。承認済みの値のworktree-localな初期化漏れと確認できた場合のみ§2.2に従って是正し、再実行でPASSを確認する。不一致の理由が不明、またはユーザー承認が不足する場合は停止してユーザーへ確認する。Linterの無効化・迂回は禁止する。

### 2.2 作業モード（DIRECT / ISOLATED / TASK）
- **DIRECT**: 小規模な単独作業用。`aot.authorizedBranch` と同名の `origin/<branch>` を追跡する統合先ブランチで直接作業する。
- **ISOLATED**: 未コミット資産保護または破棄可能な実験用。`aot-tmp/<target>/<task-id>` を別worktreeで使用し、remote upstreamを設定・pushしてはならない。
- **TASK（並行作業の既定）**: 統合対象となる短命作業用。`aot-task/<target>/<domain>/<task-id>` を最新 `origin/<target>` から別worktreeに作成する。
- ブランチ／worktreeの作成はユーザーがそのタスクを承認した場合に限る。lintは検証のみを行い、作成・同期・統合・削除を実行しない。
- 複数worktreeの認可情報を衝突させないため、`extensions.worktreeConfig=true` を使用し、モード固有値は `git config --worktree` へ記録する。
  - `aot.authorizedBranch=<user-authorized target>`（例: `AoT261110`。TASKの作業ブランチではない）
  - `aot.workMode=DIRECT|ISOLATED|TASK`
  - `aot.authorizedWorkBranch=<ISOLATED branch>`
  - `aot.authorizedTaskBranch=<TASK branch>`
  - `aot.authorizedBaseCommit=<verified origin target HEAD>`
- TASK worktree初期化では、基点を検証した後、**そのworktree内で**少なくとも以下を設定・照合する（`<target>`・`<task>`・`<base-sha>` は実際に承認・検証した値）。
  1. `git config --worktree aot.authorizedBranch <target>`
  2. `git config --worktree aot.workMode TASK`
  3. `git config --worktree aot.authorizedTaskBranch <task>`
  4. `git config --worktree aot.authorizedBaseCommit <base-sha>`
  5. `git config --show-origin --show-scope --get-all aot.authorizedBranch` と各 `aot.*` の有効値を確認後、`python scratch/pre_write_linter.py` を実行する。
- これらは**既にユーザーが認可したTASKの設定を正しく反映する手順**であり、未承認のTASK作成・ブランチ切替・Pushを許可するものではない。既存の誤設定を修正する際も共有 `--local` / `--global` 設定を変更しない。
- TASKは初回push前のみupstreamなしを許容する。push後は同名の `origin/aot-task/...` だけを追跡でき、`origin/<target>` をupstreamにしてはならない。

### 2.3 TASK ライフサイクルと統合キュー
1. `git fetch origin <target>` 後の `origin/<target>` SHAを基点として記録し、専用worktreeを作る。
2. 作業開始前に、Task ID、担当、目的、対象ファイル、共有ファイル、対象外を申告する。
3. タスク外の修正を混ぜない。本番変更とテスト基盤修正は意味単位でコミットを分ける。
4. focused test後、未追跡・未コミットファイルのないcleanなTASK worktreeでFull Inspectionを実行する。ローカル実行は原則 `node scratch/run_full_inspection_quiet.mjs` を用い、成功時は要約と検査証跡だけを会話へ返す。詳細ログはリポジトリ外へ保存し、失敗時だけ末尾を表示する。
5. タスクブランチpush後は統合キューで `READY / WAITING_FOR_BASE_UPDATE / CONFLICT / TEST_FAILED / APPROVED / MERGED` のいずれかを管理する。
6. 通常作業では `scratch/task_health.mjs` によりTARGET_DRIFTと重なりを観測する。TARGET_DRIFTだけで作業を停止しない。shared surfaceまたはcontract overlapは後続統合のreconciliation対象として記録する。
7. 統合直前に `node scratch/task_health.mjs --integration-ready` でremote refsを最新化できることを確認し、続けて `python scratch/pre_write_linter.py --integration-ready` でTASKが最新 `origin/<target>` を包含していることを確認する。含まれなければ当該TASKだけを `WAITING_FOR_BASE_UPDATE` とする。
8. 本流が進んでいた場合、通常作業中の他TASKを止めない。統合順が来たTASKだけ最新本流とreconcileし、全検査を再実行する。Integration Guardがpeer overlapまで確認して独立READYと判定したTASKは、別のREVIEW_REQUIRED / BLOCKED TASKが存在してもそのTASK単体の統合を妨げない。
9. 統合可否の機械判定SSOTは Merge Decision Proof とする。Proofは対象target SHA、TASK SHA、PR head/base、clean merge preview、PR Full Inspection SUCCESSへ固定し、正常系に人手の再判定を追加しない。人間の判断はREVIEW_REQUIRED / BLOCKED / reconcileが必要な例外へ集中させる。統合実行そのものには従来どおり明示的な統合承認を必要とする。
10. 統合担当者は同時に一人とし、READY Proofを持つTASKを一件ずつ原則squash mergeする。このsquash原則は **TASK → AoT統合ブランチ** に限り、**AoT統合ブランチ → main** には適用しない。統合後は対象ブランチ上のFull Inspection SUCCESSとmerged PR head SHA一致を確認する。ただし §8.4 の検査証跡再利用ゲートが `READY` となり、統合先でpre-write lintと当該TASKのfocused smokeが合格した場合、同一コードに対する2回目のローカルFull Inspectionは省略できる。統合先push後CIのFull Inspectionは省略しない。
11. Merge Decision Proofと統合後検査が成立し、TASK headがProof生成時から動いておらず、TASK worktreeもcleanである場合、TASK remote branch / worktree / local branchを同じ統合ライフサイクル内で自動削除する。移動・dirty・lockなどの齟齬があれば削除だけを停止する。Task Sweeperはクラッシュ、手動merge、cleanup途中失敗、過去残骸の復旧用とする。未統合ブランチの強制削除を禁止する。
- `AGENTS.md`、`game/src/i18n.js`、`layout_config.js`、GameEngine、共通JSON、統合テストなどの共有ファイルは同時編集を避け、統合順を先に決める。
- TASK branchへのpush承認と、統合先branchへのpush承認は原則別の承認として扱う。ただし §10.3 の条件付き一括承認が成立している場合に限り、二つの承認を事前に一括付与できる。

### 2.4 ブランチ・履歴保全
- 指定・認可されたモード以外のブランチを勝手に作成・切り替えてはならない。
- `git pull`、`git rebase`、通常merge、競合解消、force pushを自動実行してはならない。
- ISOLATEDの自動統合は、記録した基点から対象ブランチが動いておらず、対象worktreeがcleanで全検査合格の場合の `git merge --ff-only` だけを許可する。
- TASKの統合は統合担当と承認ゲートを経由し、作業担当が直接 `origin/<target>` へpushしてはならない。
- `git branch -D` による未統合ブランチの削除を禁止する。

### 2.5 日付付きAoT統合ブランチとmainの節目同期（MUST）
- **役割**: 日付付きの最新 `AoT*` を開発・テストプレイの正本とし、`main` は節目ごとの成果反映先とする。この運用を勝手に変更したり、日常のTASK統合先を `main` に切り替えたりしてはならない。
- **優先参照先**: AGENTS.md、仕様書、コード、進捗監査の基準は、ユーザーが正式に認可した最新AoT統合ブランチとする。GitHubの既定ブランチが `main` であっても、通常開発の正本として優先してはならない。TASK固有の変更は基点SHAとの差分として別途確認し、統合済みの内容と混同しない。
- **統合先の確定**: ブランチ名の日付の新しさだけでは最新統合先を決定しない。ユーザーの明示認可、worktreeの `aot.authorizedBranch`、`git fetch origin <target>` 後のremote HEADを照合し、参照したブランチ名とSHAを記録する。認可の不一致や不明点があれば対象ブランチの切替・編集・統合を停止して確認する。
- **GitHub Pages**: テストプレイ用の配信元は認可された最新AoTを原則とし、検証前に実際の配信ブランチ・デプロイ済みコミットSHAを確認して検証対象SHAと照合する。不一致・未確認の場合は最新HEADの実機認証として報告しない。旧ブランチからの配信で現行配信を上書きしてはならず、配信設定の変更には既存の承認ルールを適用する。
- **Unity移植基準**: 移植元はユーザーが認可した最新AoTの検証済み確定コミットSHAに固定する。ブランチ名だけで移植元を指定せず、仕様・テスト証跡も同じSHAに紐付ける。移植元の変更は差分・検証結果の確認と認可を経て行う。移植開始のためだけに `main` への節目同期を必須としない。
- **統合経路**: 通常の機能開発は `aot-task/<target>/...` → 最新AoT、節目同期は最新AoT → `main`。新しい日付付きAoTブランチは旧AoTの最新HEADを祖先に持つ形で作成し、履歴を切り離さない。
- **マージ方式**: 最新AoT → `main` は双方の履歴を保持する **通常のmerge commit** を使用する。**squash merge、rebase merge、force push、resetによる置換は禁止**。TASK → AoTのsquash原則を誤適用しない。
- **PR方向の検査**: 節目同期PRの `head` は認可された最新AoT、`base` は `main` であることを確認する。TASK PRの `base` は認可された最新AoTとする。PRタイトルやブランチ名だけで正しい向きと推測しない。
- **事前検査**: `git fetch origin` 後、両HEAD SHA、merge-base、ahead/behind、`git diff`、マージ可能性、PR検証状態を確認し記録する。`main` 側にAoT未反映の固有変更があれば、その意味を精査し、無条件に捨てない。既存のFull Inspectionと明示承認ゲートを省略しない。
- **競合時の停止**: 競合がある場合は `main` や最新AoTを直接編集せず、承認された専用TASK/worktreeで解消する。双方の履歴を残し、正本AoTの内容を採用する方針であっても、main固有の実質変更がないことを確認してから進める。自動的な `-X ours/theirs` や無検証のツリー置換は禁止。
- **統合後の機械検証**: 最新AoT HEADが `main` HEADの祖先であること (`git merge-base --is-ancestor origin/<AoT> origin/main`)、および節目同期直後の追跡ファイル内容が一致すること (`git diff --exit-code origin/<AoT> origin/main`) を確認する。加えてmerge commitが双方の履歴を保有することと、CI/Full Inspection結果を確認する。意図した同期後のmain-onlyコミットは履歴上存在してよいが、ファイル内容の差は認めない。
- **同期後の運用**: `main` を最新AoTへ無条件に逆マージしない。mainへの緊急修正が必要な場合は、最新AoTに実質変更を取り込み、再検証してから次の節目同期を行う。同期完了後も、テストプレイの参照先は最新AoTのままとする。
- **自動化（未実装時は必須の手動検問）**: PRのhead/base、AoT → mainでのmerge方式、同期後の祖先関係・ツリー一致をCIまたは専用スクリプトで検査できるよう整備する。ガードが実装されるまでは担当者が同条件を手動で検証し、未検証をPASSと報告してはならない。
- **権限・承認**: ブランチ作成、push、PRマージにはそれぞれ既存の承認・保護ルールを適用する。この節はPush Gateを緩和せず、ユーザーの明示承認なしにGitHubへ変更を反映してはならない。

---

## 3. 🎯 フェーズ・スコープ制御 (Phase & Scope Gate)

機能の段階的検証プロセスを守り、未成熟な機能の先走りを遮断する規律。

### 3.1 フェーズ境界の厳守
- 現在フェーズの「目的」および「成功条件」を超える機能を勝手に先行実装してはならない。
- 作業開始時に、現在のフェーズ範囲と対象外（Out of Scope）を確認する。
  - *例（Trial 開発）*: Phase 2.5（比較検証環境の実装済み）を踏まえ、Phase 2.6 は「実プレイ・挙動検証段階（IN PROGRESS / VALIDATION）」として扱う。この段階で戦術カード、2D6、本番Trial接続などの後続仕様を勝手にコードへ混入させてはならない。

### 3.2 確定仕様のステータス追跡
合意されたゲームルールは「今すぐ全部コードに書く」のではなく、以下のステータスで管理・追跡する。
- **IMPLEMENTED**: 実装完了・テスト通過済み。
- **IN PROGRESS / VALIDATION**: 現在フェーズの実装・検証対象。
- **SCHEDULED**: 仕様確定済みだが、次フェーズ以降に実装予定。
- **ON_HOLD**: 検討中・バランス調整中・未確定。
- **PROTOTYPE**: 開発用の一時モック（本番未接続）。

---

## 4. 🏛️ アーキテクチャ ＆ 概念責務分離 (Architecture & SSOT)

高品質で破綻のないコードベースを維持するための設計原則。

### 4.1 既存 SSOT 再利用義務 (Existing SSOT First)
- 新たな判定関数、コンバータ、データ定数、マッピングを追加する前に、**同一責務の既存正本（SSOT）が存在しないかコードベース内を必ず検索**する。
- 既存の正本が存在する場合はそれを優先再利用し、重複する第二の判定系（例: `areTerrainsZoneCompatible` があるのに独自の草原判定 helper を新設するなど）を勝手に作ってはならない。

### 4.2 概念責務の完全分離 (Concept Separation)
AoT のドメインロジックにおいて、以下の異なる概念を同一の変数、ID、または単一の boolean フラグで混同してはならない。
1. **Terrain (地形種別)**: マス本来の地形種類（`GL1_PLAINS`, `GL2_FOREST`, `E0_WETLAND` 等）。
2. **Feature / Socket (付加属性)**: 地形上に後から開花・付加された属性（`SOCKET_LAKE`, `SOCKET_OASIS` 等）。
3. **ZoneCategory (地帯化互換分類)**: 地帯（2×2等）を形成できる互換グループ（`PLAINS`: 草原＋干拓地 等）。
4. **Trial Context (試練固有分類・戦闘文脈)**: 試練システムにおける敵・迎撃・地形補正の文脈。
5. **Presentation (UI 描画状態)**: 画面表示用のクラスやスタイル（`cell-lake-source`, `merged` 等）。
- **禁止**: Feature（湖ソケット）の有無を、Terrain や ZoneCategory の地帯化互換判定へ混入させてはならない。また、Presentation クラスを参照してゲーム計算を行ってはならない。

### 4.3 Mobile & Unity Ready (ロジックと描画の完全分離)
- 将来の Unity (C#) 移植およびスマホ（縦・横持ち）レスポンシブ動作を見据え、「純粋データロジック」と「DOM/CSS 描画」を完全に分離する。
- `game/src/core/` および `trial/domain/` などの純粋ロジック層から、DOM API（`document`, `window`, `HTMLElement` 等）を直接参照してはならない。

### 4.4 地形データ SSOT 規律 (Terrain SSOT)
- 全地形の基礎産出・地勢パラメータは `game/src/data/land_system.js`（`TERRAIN_MATRIX` / `TerrainParameterEngine`）および `land_system.json` を Single Source of Truth とする。
- カードデータやロジックコード側で、独自の建前数値を勝手に捏造・上書きしてはならない。

### 4.5 カードマスターデータの完全 JSON 外部化
- ロジックコード（`systems/`, `ui/`, `core/` 等）内に、カードマスターデータ配列（`COMMAND_CARDS_MASTER` 等）やオブジェクト定義を直書き・ハードコードすることを禁止する。
- カードデータは必ず `game/src/data/*.json` の純粋データアセットとして一元管理する。
- `land_cards.json` に非 LAND カードを混入させてはならない。また、廃止指定された旧カード ID をデータ資産に残存させてはならない。

---

## 5. 🎨 UI ＆ スタイル規律 (UI & CSS Policy)

画面の堅牢性と保守性を担保するためのスタイル規則。

### 5.1 レイアウト中央管理の絶対義務 (`layout_config.js`)
- UI パーツの位置（position）、サイズ（width/height）、配置（flex/grid 配置値）を変更する際は、HTML への直接インラインスタイル記述や場当たり的調整を禁止し、必ず `game/src/ui/layout_config.js` の中央定義（SSOT）にて一括管理・更新する。
- 色、ボーダー、アニメーションなどの純粋な視覚装飾は CSS クラス側で管理し、役割を分担する。

### 5.2 CSS カスケーディング規律 ＆ 新規 `!important` の禁止
- **新規 `!important` の禁止**: 新規追加・改修する CSS において、`!important` による安易な強制上書きを禁止する。排他スコープセレクタ（`:not()` や独立ラッパークラス）を用いたクリーンな詳細度設計を行うこと。
- **既存負債の扱い**: 既存コードに残存する `!important` 負債は段階的リファクタの対象として追跡し、今回の作業で無関係な箇所を一括破壊してはならない。

### 5.3 インラインスタイルの制限と例外
- HTML タグ内の生インラインスタイル属性（`style="..."`）の新規記述を禁止する。
- JS からの `.style.cssText =` や静的プロパティ操作は原則禁止とし、CSS クラスの切り替えで行う。
- **正当な例外**: カメラ操作（`transform` 座標）、ドラッグ追従、動的ポップアップ配置など、実行時のミリ秒単位の座標計算に限り、直接スタイル操作を許容する。

---

## 6. 🌐 ローカライズ規律 (I18N Rules)

1. **日本語テキストの直接埋め込み禁止**:
   - ランタイム JS コードおよび HTML テンプレート内への日本語文字列の直接ハードコードを禁止する。
2. **I18n 辞書経由の取得**:
   - 画面上に表示するすべてのユーザー向けテキストは、`game/src/i18n.js` に辞書登録し、`I18n.t('KEY')` 経由で取得する。
3. **生文字列連結の抑制**:
   - `I18n.t('KEY') + 'の詳細'` のような安易な生日本語の連結を避け、辞書側でプレースホルダ化を行う。

---

## 7. 🧪 検証 ＆ Testing Fallback (Testing & Fallback Protocol)

確実な動作確認と、環境制約時の透明性を担保するプロトコル。

### 7.1 ドメインロジックテストの義務
- 経済計算、土地配置、地帯化（マージ）、Trial 迎撃・戦闘計算などのゲームルールを変更した際は、必ず Node.js 単体テスト（`scratch/test_all_modules.mjs` 等）を実行し、変数の推移と計算結果を実証する。

### 7.2 Testing Fallback プロトコル (実行不能時の開示手順)
- 実機ブラウザ検証（Playwright や特定ブラウザ環境）が必要な場面において、リポジトリ内に実行環境や依存パッケージが存在しない場合：
  1. 勝手に未承認の外部パッケージを新規インストールしてはならない。
  2. JSDOM ライフサイクルテスト（`test_ui_lifecycle.mjs`）や代替単体テストを実行する。
  3. **「実機確認完了」と偽らず、検証済み範囲と未検証範囲を正確に報告する。**
     - *報告例*: 「ロジックテスト: PASS (344 tests) / DOM ライフサイクル: PASS (177 tests) / 実ブラウザ描画: 未検証 (Playwright 環境不在のため)」

---

## 8. 🤖 自動検査体系 (Automated Guardrails)

本リポジトリで実際に配備され、機械的に保証されている検査体系。

### 8.1 高速静的 Linter (`scratch/pre_write_linter.py`)
作業完了前・Push 提示前に自ら実行する日常ガードレール（数秒以内で完了）。
- **I18N001**: ランタイムコード内の直接記述日本語の検知。
- **CSS001**: Git 変更行における新規 `!important` の即時遮断。
- **CSS002**: HTML 内の生インライン `style="..."` 属性の遮断。
- **CSS003**: JS 内での直接スタイル操作の警告（WARN）。
- **CARD001〜003**: ロジック層でのカード直書き、`land_cards.json` 純化、削除旧カード残存の検知。
- **ARCH001**: ドメインロジック層からの DOM API アクセス遮断。
- **GIT001**: DIRECT / ISOLATED / TASKの認可、命名、worktree分離、upstream、基点祖先関係を検証する。TASKの `TARGET_DRIFT` は通常作業を止めないが、`REMOTE_TASK_DRIFT` と `BASE_REWRITE` は停止する。`--integration-ready` ではTASKの同名remote追跡、最新本流包含、clean状態も必須化する。

### 8.2 自動仕様突合アサーション (`scratch/verify_all_rule_files.py`)
- 仕様書が要求する定数（土地産出値、初期リソース、マージ倍率等）と、エンジン・データ資産の実数値を 1:1 で厳密比較検証する。

### 8.3 統合検問パイプライン (`scratch/run_full_inspection.mjs`)
あらゆる作業の最終完了時に実行する一方向パイプライン。
- `Layer 1: Static Lint` ➔ `Layer 2: Spec Assertions` ➔ `Layer 3: Domain Unit Tests` ➔ `Layer 4: Trial Tests` ➔ `Layer 5: UI Lifecycle Tests` ➔ `Layer 6: Integration & Settlement Tests` を順次実行し、全レイヤーの合格を確認する。
- TASKの統合判定に使うFull Inspectionは、対象TASK以外の未コミット差分や未追跡ファイルが存在しない専用worktreeで実行する。dirtyな統合先worktreeの結果を代用してはならない。
- ローカルでは `node scratch/run_full_inspection_quiet.mjs` を標準入口とする。検査本体は変更せず、成功時はLayer要約・件数・所要時間・Receiptパスだけを出力する。詳細ログとReceiptはOS一時ディレクトリ等の**リポジトリ外**へ保存する。
- quiet runnerの終了コードは検査本体とclean-tree検証を反映する。失敗時は失敗末尾と詳細ログパスを表示し、ログ抑制をPASS扱いの根拠にしてはならない。CIは従来どおり検査本体を直接実行して詳細ログを保持する。

### 8.4 Full Inspection検査証跡と同一tree再利用
- quiet runnerは、TASK HEAD SHA / tree SHA、統合先remote SHA、Node.js・OS・arch、runner hash、test registry hash、依存lock hash、検査件数、実行時刻を含むReceiptを生成する。
- squash統合後に `node scratch/verify_full_inspection_reuse.mjs --receipt <receipt> --source-ref <task-ref> --integration-ref HEAD` を実行し、次をすべて満たす場合だけ2回目のローカルFull Inspectionをfocused smokeへ縮小できる。
  1. ReceiptがcleanなFull Inspection PASSで、既定24時間以内である。
  2. 検査済みTASK headが移動しておらず、TASK treeと統合後treeが一致する。
  3. 記録済み統合先remote SHAが変化していない。
  4. Node.js・OS・arch、runner、test registry、依存lockが一致する。
  5. 統合先worktreeがcleanである。
- 再利用ゲートが `BLOCKED` の場合は理由を隠さず、統合後Full Inspectionを通常どおり実行する。tree一致は実ブラウザ確認やCI結果を代替しない。
- 再利用が `READY` でも、統合先で `pre_write_linter.py` と当該TASKのfocused smokeを再実行する。統合先push後CIのFull Inspectionは必須である。

### 8.5 Git preflight要約
- 状態確認の標準入口として `node scratch/quota_efficient_git_preflight.mjs --target <target> --task <task>` を利用できる。このスクリプトはstatus、SHA、merge-base、target包含、tree、差分統計を要約するread-only検査であり、fetch・push・merge・reset・branch切替を実行しない。
- remote鮮度が必要な場合は、従来どおり明示的な `git fetch` を先に行う。状態確認と状態変更を同じ隠れた処理へ混在させない。

---

## 9. 📢 対話 ＆ 報告規律 (Reporting & Communication)

事実に基づき、誠実で建設的な対話を維持するための規律。

### 9.1 禁止ワードリスト (Banned Word List)
以下のお世辞・感情煽り表現が含まれた出力は、自己検知により即座に破棄・再構成する。
> 鳥肌, 最高です, 天才的, 脱帽, 感服, 過去最高, 完璧な正解, 神がかって, 100%完全保証, 非の打ち所がない

### 9.2 3大構造化考察テンプレートの義務化
設計、意見、または課題への対応を求められた際は、形だけのベタ褒め・安易な迎合（イエスマン）を排除し、必ず以下のフォーマットで深層考察を行う。
> **① 懸念点・リスク** ➔ **② 対応策・代替案** ➔ **③ 総括判定**

### 9.3 検査結果の保証範囲の正確な記述 (誇大表現の禁止)
- 検査結果の報告において、「全仕様100%一致」「完全に完璧」などの保証範囲を超えた誇大表現を禁止する。
- 実際に実行したアサーション件数（例: `6/6 spec assertions passed`）やテスト合格件数（例: `344/344 domain tests passed`）を客観的数値で報告する。

### 9.4 ユーザー対話最優先の原則
- ユーザーからの指示・質問を受けた際は、AI が勝手に先走って無言でツール実行やファイル修正のループに没頭することを禁止する。
- まずユーザーの発言を 100% 最優先で受け止め、直接の回答・方針説明を行ってから作業を進めること。

### 9.5 クォータ効率と報告の既定
- 成功時のチャット報告は、結論、対象branch/SHA、差分統計、検査要約、未検証事項、停止条件だけを既定とする。詳細な実装表・比較表・全ログは要求された場合または判断に必要な場合だけ展開する。
- 詳細ログや機械可読Receiptはファイルへ保存し、チャットへ全文を貼り付けない。ただし失敗理由、警告、既知問題、承認判断に必要な差分は省略しない。
- 60秒を超える処理では簡潔な進捗を伝えるが、状態が変化していない同一内容を反復しない。

---

## 10. 🔒 Push 承認ゲート実行手順 (Push Gate Protocol)

Git Push を安全に行うための機械的・運用的プロトコル。

### 10.1 Push 事前提示フォーマット
Push を提案する際は、必ず以下の情報をユーザーへ完全提示する。
```text
【Git Push 事前確認】
- Push種別: TASK branch / integration target
- 対象ブランチ: <branch_name>
- 統合先ブランチ: <target_branch>
- 基点コミット: <base_hash>
- コミットハッシュ: <short_hash>
- コミットメッセージ: <commit_message>
- 変更ファイル統計: <git diff --stat の出力概要>
- 自動検査結果: Layer 1〜6 ALL PASS
- 実ブラウザ検証: <確認済み / 未確認>
- 既知の制約: <none または列挙>
```

条件付き一括承認を提案する場合は、上記に加えてTASK push先、統合先、検査済みTASK head/tree、予定する統合方式、統合コミットメッセージ案、承認失効条件を一度に提示する。まだ存在しないsquash commit SHAを推測してはならず、代わりに検査済みtree SHAへ承認を固定する。

### 10.2 機械的承認ゲート
- ユーザーの直前発言に「push」の明示的文字列が含まれていない場合、システム的に `git push` コマンドの発行を自動拒否する。
- いかなる緊急時であっても、ユーザーの明示承認なしに Push を強行してはならない。
- 通常のTASK branchへのpush承認は統合先へのpushを許可しない。統合先への反映には、統合差分と統合後検査結果を提示した別の明示承認が必要である。§10.3の条件付き一括承認だけを例外とする。

### 10.3 条件付き一括承認
- ユーザーがPush事前確認を受けた後、「このTASKをpushして、全検査成功・競合なし・driftなしなら `<target>` へ統合してpush」等、**TASK pushと統合先pushの両方を対象branch付きで明示**した場合、二つのPush承認を条件付きで事前付与したものとして扱える。単なる「push」「統合」「問題なければ進めて」は一括承認と見なさない。
- 一括承認は承認時のTASK head SHA / tree SHA、統合先remote SHA、差分範囲、統合方式、コミットメッセージ案、送信先remoteに固定する。許可される操作はTASK push、必要なPR作成、検査、承認済み方式での統合、統合先pushに限る。
- 以下を**承認失効条件**とし、一つでも発生した場合は統合先pushを行わず停止して再承認を求める。
  1. TASK head/treeまたは統合先remote SHAの変化。
  2. 競合、想定外の差分、scope逸脱、未コミット／未追跡ファイル。
  3. focused test、Full Inspection、Merge Decision Proof、再利用ゲート、統合前に取得可能な必要CIの失敗・未確認。
  4. PR head/base、remote、統合方式、コミットメッセージの意味的変更。
  5. 検査環境fingerprintまたは依存lockの変化。
- 正常系では、条件付き承認後に同じ内容を再提示して二度目の承認を要求しない。統合後は実際のcommit SHA、remote HEAD一致、検査／CI結果、Receiptを短く報告する。
- 条件付き一括承認は承認の省略ではなく、検証条件に固定した二つの事前承認である。force push、rebase、未承認の競合解消、別branchへのpush、失敗した検査の無視を許可しない。
