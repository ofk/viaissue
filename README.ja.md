# ViaIssue

[English](https://github.com/ofk/viaissue/blob/main/README.md) · 日本語

**Git 管理のデータを Issue から更新。**

ViaIssue を使うと、Git で管理している JSON の変更を、GitHub Issue や JSON Schema に基づく Issue Forms から提案できます。変更を JSON Schema で検証し、承認されたリクエストをコミットまたはプルリクエストで反映します。同じ変更を CLI で事前に確認できます。

## クイックスタート

Node.js 22 以降を使い、データを管理する Git リポジトリで次を実行します。

```sh
npm install -D viaissue
npx viaissue init
```

Collection の登録と変更のプレビューは[導入ガイド](https://github.com/ofk/viaissue/blob/main/docs/ja/getting-started.md)を参照してください。

## ドキュメント

- [CLI の使い始め方](https://github.com/ofk/viaissue/blob/main/docs/ja/getting-started.md)
- [設定、JSON Patch リクエスト、Issue Forms](https://github.com/ofk/viaissue/blob/main/docs/ja/configuration.md)
- [リポジトリ種別ごとの GitHub 設定、承認、復旧](https://github.com/ofk/viaissue/blob/main/docs/ja/github.md#githubcom-の環境別設定)
- [JavaScript・TypeScript ライブラリの利用方法](https://github.com/ofk/viaissue/blob/main/docs/ja/library.md)
- [シリーズ・章・節を扱うサンプル](https://github.com/ofk/viaissue/blob/main/examples/books/README.ja.md)
- [リリースノート](https://github.com/ofk/viaissue/blob/main/CHANGELOG.ja.md)

## 開発

`mise run setup` でロック済みの依存関係をインストールし、Git hook を有効にします。`mise run check` で整形、lint、ビルド、テスト、生成したワークフローを確認します。[設計判断の記録](https://github.com/ofk/viaissue/tree/main/dev/adr/)も参照してください。

## ライセンス

[MIT](https://github.com/ofk/viaissue/blob/main/LICENSE)
