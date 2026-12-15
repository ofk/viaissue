# はじめに

[English](../getting-started.md) · 日本語

Node.js 22 以降と npm を使います。[書籍サンプル](../../examples/books/README.ja.md)で試すか、自分の Git リポジトリに導入してください。

## インストールと初期化

データを管理する Git リポジトリで ViaIssue をインストールし、プロジェクトを初期化します。

```sh
npm install -D viaissue
npx viaissue init
npx viaissue scaffold data books
npx viaissue generate
npx viaissue validate
```

デフォルトは `trusted` ポリシーと直接コミットです。端末で設定を選ぶには `npx viaissue init --interactive`、スクリプトから指定するには `--policy` と `--strategy` を使います。既存のデータと Schema を使う場合は次のように登録します。

```sh
npx viaissue scaffold data books --file data/books.json --schema schemas/books.schema.json
```

## 変更のプレビューと適用

上で作成した空の `books` Collection に対して、変更後のデータから Issue 用のリクエストを生成します。

```sh
printf '%s\n' '[{"title":"Example book"}]' > proposed-books.json
npx viaissue diff books proposed-books.json --markdown > issue.md
npx viaissue plan issue.md --json
```

計画には元のリビジョン、JSON Patch、変更前後のデータが含まれます。`npx viaissue apply issue.md` でローカルの Collection を更新します。GitHub で試す場合は、既定ブランチの Collection が元のリビジョンと一致する状態で、`issue.md` の内容を Issue として投稿してください。Schema やフォーム定義を更新したら、`npx viaissue generate` と `npx viaissue validate` を実行します。CI では `npx viaissue generate --check` で生成物のずれを検出できます。

標準入力からリクエストを読む場合は `-` を、現在の Git ルート以外のプロジェクトを指定する場合は `--root <directory>` を使います。複数 Collection を変更するリクエストやフォームの生成は、[設定ガイド](configuration.md)を参照してください。

## GitHub Actions を有効にする

適用方式を選び、[リポジトリ種別ごとの設定](github.md#githubcom-の環境別設定)を行います。設定、データ、Schema、生成ファイル、npm ロックファイルを既定ブランチにコミットします。

## ソースから試す

ViaIssue のソースをチェックアウトしたディレクトリから、サンプルの節の編集をプレビューします。

```sh
npm ci
npm run build
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md
```

ソースから配布物を作る場合は、ViaIssue のチェックアウトで `npm pack` を実行します。データを管理するリポジトリで `npm install -D /path/to/package.tgz` を実行し、生成した tarball をインストールします。GitHub Actions で tarball を使う場合は、そのリポジトリに置いて相対パスでインストールすると、CI でもロックファイルから解決できます。
