# 0001 ViaIssue の基盤

1. TypeScript ESM の単一 npm パッケージとし、Node.js 22 以降で CLI とライブラリを提供する。ローカルのコアから GitHub とファイルシステムを分離する。
2. JSON Schema、JSON Patch、YAML、Markdown は既存ライブラリで処理する。変更要求は登録済み Collection 1 件への原子的なバッチとし、元ドキュメントのリビジョンを必須とする。
3. GitHub は最新の既定ブランチで計画し、承認対象を内容のハッシュで固定する。ブランチ更新は期待する HEAD を条件に行う。PR は GitHub のレビューとマージに従う。
4. Issue Forms の編集単位と安定 ID は設定で宣言する。型と制約は Schema に置き、フォームのバージョンを設定と Schema から計算する。
5. 実装順はローカル変更、GitHub 永続化、フォーム、異常系テストとサンプル。Bootstrap のローカル checkout `fea8522` を参照し、mise、固定依存、ADR、テスト、hook を採用する。
