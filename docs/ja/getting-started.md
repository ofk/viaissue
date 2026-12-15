# はじめに

[English](../getting-started.md) · 日本語

Node.js 22 以降と npm を使います。[書籍サンプル](../../examples/books/README.ja.md)で試すか、自分の Git リポジトリに導入してください。

## インストールと初期化

パッケージは未公開です。ViaIssue のソースをチェックアウトし、次を実行します。

```sh
npm ci
npm pack
```

データを管理するリポジトリに移動し、作成した tarball のパスを指定します。

```sh
npm install -D /absolute/path/to/viaissue/viaissue-0.1.0.tgz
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

適用方式を選び、[リポジトリ種別ごとの設定](github.md#githubcom-の環境別設定)を行います。設定、データ、Schema、生成ファイル、npm ロックファイルを既定ブランチにコミットします。npm 公開前は、ランナーが tarball を取得できるようにしてください。たとえば tarball をリポジトリに配置して相対パスでインストールすると、CI でもロックファイルから解決できます。公開後は `npm install -D viaissue` でインストールできます。
