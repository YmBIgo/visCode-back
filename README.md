# VisCode

VisCode は、Git のコミット履歴からソフトウェアの機能の変遷を読み解き、ウェブで可視化することを目指す実験プロジェクトです。現在は TypeScript 製のコマンドラインツールとして、コミットごとの機能構成と、開発目的ごとにまとめた履歴を JSON に出力します。ウェブ画面の構想は [doc/flow.md](doc/flow.md) を参照してください。

## セットアップと実行

Node.js 22 以上、npm、Git、GitHub CLI（`gh`）、OpenAI API キーが必要です。コマンドはこのプロジェクトのルートで実行します。

```sh
npm ci
gh auth login
git clone https://github.com/mysqljs/mysql.git seed/mysql
export OPENAI_API_KEY='<OpenAI API キー>'
npm run build
npm start
```

`gh` で認証済みの場合と、`seed/mysql` にクローン済みの場合は、該当する手順を省略できます。実行時には GitHub API から取得した変更ファイル名と差分を OpenAI Responses API に送信します。既定のモデルは `gpt-6-luna` で、モデル名は [src/llm/openai.ts](src/llm/openai.ts) で設定しています。

別の GitHub リポジトリを分析する場合は、対象をローカルにクローンし、[src/index.ts](src/index.ts) 末尾の `gitPath`、`owner`、`repo` を変更して再ビルドします。ローカルの履歴から取得するコミット SHA は、指定した GitHub リポジトリに存在する必要があります。

## 処理の流れ

1. ローカルの `HEAD` から第1親だけをたどってコミット履歴を取得し、古いものから最大16件を処理します。
2. 各コミットの変更ファイルと差分を `gh api` で取得し、OpenAI に機能の追加・変更・削除を分析させます。
3. 差分、分析結果、直前の機能状態木をもとに、更新後の木を生成します。機能状態木はソフトウェアの機能を階層化したもので、各ノードに関連ファイルと変更コミットの SHA を記録します。
4. コミットごとの木を保存し、蓄積した履歴を最大8ブロックに分けて OpenAI に渡します。共通の開発目的を持つ連続した変更をグループにまとめます。

## 出力

実行ごとに `data/<リポジトリ名>/<実行開始時のUnixタイムスタンプ（ミリ秒）>/` に保存します。

| ファイル | 内容 |
| --- | --- |
| `functionGraph_0.json`、`functionGraph_1.json`、… | 各コミット処理後の機能状態木。番号は処理順で、0 から始まります。各ノードには `id`、`name`、`description`、`files`、`shas`、`children` があります。 |
| `groups.json` | 開発履歴グループの配列。各グループに名前、説明、開始・終了コミットのインデックス、下位要素の ID が含まれます。 |

グループ化は各コミットの木を保存した後に実行されます。グループ化に失敗した実行でも、それまでに保存された木は参照できます。現行コードはグループ化の応答を JSON 配列として読み取りますが、プロンプトは `groups` フィールドを示しているため、モデルがオブジェクトを返すと `groups.json` の生成前に処理が止まります。

## 主なソース

| ファイル | 役割 |
| --- | --- |
| [src/index.ts](src/index.ts) | コミット分析、機能状態木の更新、履歴のグループ化、JSON 保存 |
| [src/utils/process.ts](src/utils/process.ts) | ローカル Git 履歴と GitHub API からのコミット情報の取得 |
| [src/prompt/tree.ts](src/prompt/tree.ts) | 機能分析、状態木の生成、履歴のグループ化に使うプロンプト |
| [src/converter/tree.ts](src/converter/tree.ts) | 分析結果の整形と、ノード ID によるファイル・コミット情報の引き継ぎ |
| [src/llm/openai.ts](src/llm/openai.ts) | OpenAI Responses API の呼び出しと再試行 |
