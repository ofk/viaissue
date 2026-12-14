# ViaIssue

設計判断は dev/adr、公開インターフェースは README と docs を先に読む。
mise setup で固定依存を復元し、mise check で全体を確認する。
CLI・GitHub・フォームの入力は src/core.ts の変更検証を経由させる。
承認対象の固定、対象ファイルの制限、競合・再処理のテストを維持する。
公開、push、リモート設定変更は明示的な許可を得る。
