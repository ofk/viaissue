# ViaIssue

[English](README.md) · 日本語

**Git 管理のデータを Issue から更新。**

ViaIssue を使うと、Git で管理している JSON の変更を、GitHub Issue や JSON Schema に基づく Issue Forms から提案できます。変更を JSON Schema で検証し、承認されたリクエストをコミットまたはプルリクエストで反映します。同じ変更を CLI で事前に確認できます。

## 試す

Node.js 22 以降を使い、このリポジトリのチェックアウトでサンプルの節の編集をプレビューします。

```sh
npm ci
npm run build
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md
```

npm パッケージは未公開です。[ローカルの tarball からインストールし、リポジトリを設定する](docs/ja/getting-started.md)。

## ドキュメント

- [CLI の使い始め方](docs/ja/getting-started.md)
- [設定、JSON Patch リクエスト、Issue Forms](docs/ja/configuration.md)
- [リポジトリ種別ごとの GitHub 設定、承認、復旧](docs/ja/github.md#githubcom-の環境別設定)
- [JavaScript・TypeScript ライブラリの利用方法](docs/ja/library.md)
- [シリーズ・章・節を扱うサンプル](examples/books/README.ja.md)

## 開発

`mise run setup` でロック済みの依存関係をインストールし、Git hook を有効にします。`mise run check` で整形、lint、ビルド、テスト、生成したワークフローを確認します。[設計判断の記録](dev/adr/)も参照してください。

## ライセンス

[MIT](LICENSE)
