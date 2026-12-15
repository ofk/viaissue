# 変更履歴

[English](CHANGELOG.md) · 日本語

## 0.1.0

- Git で管理する JSON の変更を、GitHub Issue や JSON Schema に基づく Issue Forms から提案できます。同じリクエストを CLI でプレビュー・適用し、JavaScript・TypeScript API で変更計画を作成できます。
- 承認されたリクエストを直接コミットまたはプルリクエストで反映します。書き込み前にリビジョンと Schema を検証し、適用済みの Issue を記録して安全に再試行できるようにします。
- 直接コミット後、またはプルリクエストが既定ブランチに入った後に、結果を通知して Issue を閉じます。

GitHub.com では Free の非公開リポジトリでの直接コミットと、公開リポジトリでの PR 作成・手動マージ・Issue の自動クローズを確認しました。PR 方式には既定ブランチの厳格な保護設定が必要です。GitHub の自動マージ、Enterprise Cloud、Enterprise Server は実環境で未検証です。[GitHub の設定ガイド](docs/ja/github.md)を参照してください。
