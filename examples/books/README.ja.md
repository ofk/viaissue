# 書籍サンプル

[English](README.md) · 日本語

シリーズ・章・節を一つの JSON ファイルに保存する Collection です。データの保存形式を保ったまま、Schema と設定から各階層の Issue Forms を生成します。

ViaIssue のソースディレクトリでビルドし、サンプルを確認します。

```sh
npm run build
node dist/cli.js --root examples/books generate --check
node dist/cli.js --root examples/books validate
node dist/cli.js --root examples/books plan examples/books/requests/reorder.json --json
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md --json
node dist/cli.js --root examples/books plan examples/books/requests/site-update.json --json
```

並べ替えのリクエストは章と節を一括で移動します。フォームのリクエストは親 ID `handbook` と `intro` を使い、`welcome` 節の本文を変更します。`site-update.json` は異なる Collection にある節と関連資料を一つのリクエストで更新します。変更を保存するには、サンプルのコピーに対して `apply` を実行してください。一つのリクエストを適用したら、残りのリクエストは更新後の Collection のリビジョンで作り直します。

公開リポジトリではサンプルの `policy.mode: trusted` を使い、書き込み権限のない利用者のリクエストをレビューします。Enterprise Cloud の内部リポジトリで人手による承認を省略する場合は `policy.mode: open` に変更します。新規設定なら `viaissue init --policy open` で明示的に選べます。どちらのポリシーも `commit` と `pull-request` を選べます。

SSG は `data/books.json` を直接読み込めます。たとえば Astro では相対パスで JSON をインポートし、シリーズと章からルートを作成して、各章に節を表示します。更新後の既定ブランチをビルド対象にするには、リポジトリの既存のデプロイワークフローを使ってください。
