# GitHub で ViaIssue を運用する

[English](../github.md) · 日本語

ViaIssue の設定、生成したワークフロー、管理対象データは既定ブランチに置きます。npm のロックファイルもコミットしてください。書き込みジョブは既定ブランチをチェックアウトし、インストールスクリプトを無効にしてロック済みの依存関係をインストールし、リポジトリの `GITHUB_TOKEN` を使います。通常は Contents と Issues の書き込み権限が、PR 方式では Pull requests の書き込み権限も必要です。[GitHub トークン認証](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)

## GitHub.com の環境別設定

Enterprise の非公開リポジトリは、GitHub Enterprise Cloud 上の非公開リポジトリを指します。

| 機能                                | 公開（Free を含む）                                                      | Free の非公開                                      | Enterprise の非公開                                                      |
| ----------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------ |
| Issue の投稿、承認、直接コミット    | 書き込みジョブが既定ブランチを更新できれば利用可能                       | 書き込みジョブが既定ブランチを更新できれば利用可能 | 組織ポリシーとブランチルールが書き込みを許可すれば利用可能               |
| ViaIssue による PR 作成と手動マージ | 下記の必須チェックとブランチ保護を設定すれば利用可能                     | 必要なブランチ保護を使えないため利用不可           | 下記の設定があれば利用可能。組織ポリシーも適用                           |
| GitHub の自動マージ                 | PR 方式で任意に有効化                                                    | 利用不可                                           | PR 方式で任意に有効化。組織ポリシーも適用                                |
| 結果コメントと Issue のクローズ     | 直接コミット時、または PR マージ後に既定ブランチの処理記録を確認して実行 | 直接コミット時に実行                               | 直接コミット時、または PR マージ後に既定ブランチの処理記録を確認して実行 |

**GitHub Pro または Team** の非公開リポジトリでも、必要なブランチ保護を利用できます。GitHub Enterprise Server の互換性はバージョンとランナーの構成によります。[ブランチ保護の利用条件](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches) · [自動マージの利用条件](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)

### 機能ごとに必要な設定

| 機能                             | GitHub の設定または利用者の操作                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Issue の投稿                     | **Settings → General → Features** で **Issues** を有効にします。GitHub Actions を有効にし、生成ワークフローが使用する checkout と setup-node を許可します。                                                                                                                                                                                                                                                                                |
| Issue の承認                     | `viaissue.yml` の `policy.mode` を `trusted` または `manual` にします。承認を求められたら、書き込み権限者が計画を確認し、その Issue に表示された `/viaissue approve <digest>` をそのまま投稿します。一般の投稿者にも意図的に編集を許可する場合は `policy.mode: open` にします。                                                                                                                                                            |
| 直接コミット                     | `persistence.strategy: commit` を指定します。書き込みジョブには **Contents: write** と **Issues: write** が必要です。既定ブランチのルールでコミットが許可されている必要があります。PR 必須のルールがある場合、この方式では書き込めません。                                                                                                                                                                                                 |
| PR 作成と手動マージ              | `persistence.strategy: pull-request` を指定して再生成します。**Settings → Actions → General → Workflow permissions** で **Allow GitHub Actions to create and approve pull requests** を有効にします。既定ブランチを対象に **Active** な Ruleset を作り、**GitHub Actions** の **viaissue-verify** を必須にして **Require branches to be up to date before merging** を有効にします。バイパスの対象は追加せず、マージキューは無効にします。 |
| PR のチェック                    | PR に **Approve workflows to run** が表示されたら、書き込み権限者が選択し、必須チェックの完了を待ってからマージします。この操作とは別に、Issue 上で変更計画の承認を行います。                                                                                                                                                                                                                                                              |
| PR の自動マージ                  | **Settings → General → Pull Requests** で **Allow auto-merge** と使用するマージ方法を有効にします。`persistence.autoMerge` を `merge`、`squash`、`rebase` のいずれかに設定して再生成します。PR の必須要件は引き続き適用されます。                                                                                                                                                                                                          |
| PR の結果通知と Issue のクローズ | 現行のワークフローを再生成して既定ブランチにコミットします。通知ジョブはコミット済みの処理記録を検出し、定期的にも確認します。必要な権限は **Contents: read** と **Issues: write** で、追加のトークンやリポジトリシークレットは不要です。                                                                                                                                                                                                  |

生成するワークフローにはジョブの権限が明記されています。Enterprise Cloud で設定項目が表示されない場合や設定が反映されない場合は、継承している組織・エンタープライズポリシーも確認してください。[Actions の設定](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Ruleset の作成](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) · [ボットが作成した PR のワークフロー承認](https://docs.github.com/en/actions/concepts/security/github_token)

**GitHub.com で検証済みの項目**は、Free の非公開リポジトリでの手動承認・直接コミットと、公開に切り替えた検証リポジトリでの手動 PR マージ・自動通知・自動クローズです。Enterprise Cloud と GitHub の自動マージは設定方法を記載しており、実環境での検証は残っています。[直接コミット](https://github.com/ofk/viaissue-e2e/issues/1) · [公開リポジトリでの PR と通知](https://github.com/ofk/viaissue-e2e/issues/5)

## 承認ポリシーと適用方式を選ぶ

| ポリシー  | 書き込み権限者 | その他の Issue 投稿者 |
| --------- | -------------- | --------------------- |
| `trusted` | 自動           | 承認が必要            |
| `open`    | 自動           | 自動                  |
| `manual`  | 承認が必要     | 承認が必要            |

書き込み権限者は、現在のリポジトリ権限が write、maintain、admin のいずれかの GitHub ユーザーです。公開範囲に関係なくデフォルトは `trusted` です。`open` を指定すると一般の投稿者にも登録済みデータの変更を許可します。公開リポジトリで `open` を使う場合、ジョブはログにその旨を記録します。

ViaIssue は現在の計画に対応する承認コマンドをコメントします。コメントにあるコミットの時点で、`viaissue plan issue.md --json` を使って提案を確認し、表示された `/viaissue approve <digest>` をそのまま投稿します。ViaIssue はコメント投稿者と現在の Issue 本文を API で確認します。ダイジェストには、Issue 本文、リポジトリ、Issue 番号、既定ブランチの HEAD、解決済みの変更が含まれます。Collection が変わっていなくても、ベースブランチの変更で再承認が必要になる場合があります。

- **直接コミット**がデフォルトです。計画時と既定ブランチの HEAD が一致する場合だけ、GitHub がコミットを作成します。ブランチルールやトークンの制約によって拒否されることがあります。
- **PR 方式**は Issue ごとのブランチを使用し、GitHub でマージします。上記のとおり、Actions による PR 作成、`viaissue-verify`、最新ブランチの要件を設定し、バイパスやマージキューを無効にします。チェックは、ベースや変更ファイルが処理記録と一致しない PR を拒否します。デフォルトのトークンで確認できる Active な Ruleset を推奨します。従来のブランチ保護の確認には Administration の読み取り権限が必要な場合があります。必要な保護を確認できないと ViaIssue は停止します。[Actions の設定](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Rules API](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)

GitHub の自動マージを使う場合は、リポジトリで有効にし、許可されているマージ方法を選択します。

```yaml
persistence:
  strategy: pull-request
  autoMerge: squash
```

そのほかの値は `merge` と `rebase` です。ViaIssue は自動マージを有効にする前に、PR の内容と HEAD の SHA を照合します。GitHub はブランチチェックと必須レビューを引き続き適用します。すでにマージ可能な場合、ViaIssue は照合済みの HEAD の SHA を指定してマージを要求できます。提案が古くなった場合は新しいリクエストを作成してください。[GitHub の自動マージ](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository)

`viaissue github setup` は、API アクセス、既定ブランチの現在の HEAD、ローカルの生成ファイル、適用方式に必要なブランチルールを確認します。自動マージを使う場合はリポジトリ側の設定も確認します。書き込み権限は、実際の変更を要求した時点で GitHub が判定します。[Commit API](https://docs.github.com/en/graphql/reference/commits#createcommitonbranch)

## 再試行と復旧

リクエストの元データは Issue に残ります。ViaIssue のワークフローを手動実行し、対象の Issue 番号を指定してください。番号を空欄にすると、開いているリクエストを一括で確認します。CLI からも同じ操作ができます。

```sh
viaissue github reconcile 42
viaissue github reconcile --all
```

最新で変更のないチェックアウトから、`GITHUB_TOKEN` と `GITHUB_REPOSITORY=owner/repo` を設定して実行します。GitHub Enterprise では `GITHUB_API_URL`、`GITHUB_GRAPHQL_URL`、`GITHUB_SERVER_URL` も設定します。Actions ではこれらの値が環境に渡されます。一括処理は Issue 番号ごとに結果を報告し、必要に応じて既定ブランチを取得し直して、ポリシー、承認、リビジョンを再確認します。Issue に新しい診断結果や承認コマンドを投稿するには、番号を指定して実行します。

ViaIssue はデータと Issue 番号に対応する処理記録を一緒にコミットします。書き込み済みの場合、再試行でデータを二重に変更せず通知とクローズを完了できます。PR 方式では、処理記録が既定ブランチに入るまで Issue を開いたままにします。既定ブランチに処理記録が追加されると通知ジョブが起動します。通知ジョブは Contents の読み取り権限で処理記録を確認し、記録がある Issue を閉じます。PR 方式では定期実行でも未処理の記録を確認し、GitHub トークンでのマージや未配送の push イベントを補います。`pull_request_target` を使用していたバージョンから更新する場合は、ワークフローを再生成してください。データを元に戻す際は処理記録を残し、意図的に同じ変更を再適用する場合は新しい Issue を作成します。同一 Issue の同時処理を抑えるために同時実行グループを使い、イベントが欠落した場合にも、GitHub の HEAD 照合条件で競合する書き込みを防ぎます。

GitHub に書き込みを拒否された場合は、ワークフローのログと現在のルールを確認します。承認済みのデータが古くなった場合は、現在のデータに対してリクエストを再生成し、再承認を求めます。すでに PR が作られている場合は、新しい Issue で変更を提出します。

## ビルドやデプロイと連携する

通常、標準の `GITHUB_TOKEN` で行った push は後続の push トリガーのワークフローや GitHub Pages のビルドを起動しません。ViaIssue が作成した PR のワークフローは、書き込み権限者の実行承認が必要な場合があります。デプロイのワークフローには、たとえば次のように明示的なトリガーを設定します。

```yaml
on:
  workflow_dispatch:
    inputs:
      revision:
        description: Applied default-branch commit SHA
        required: true
        type: string
```

信頼済みの運用担当者は `gh workflow run deploy.yml --ref main -f revision=<applied-sha>` で起動できます。`main` は既定ブランチ名に置き換えます。自動連携する場合は、既定ブランチ上の Issue の処理記録を確認した上で、Actions の書き込み権限を使って REST の workflow dispatch エンドポイントを呼び出します。`inputs.revision` をチェックアウトする前に、指定されたコミットが既定ブランチに含まれることを確認してください。信頼済みのワークフローから、確認済みのリビジョンを渡して既存の `workflow_call` ビルドを呼び出すこともできます。[GitHub トークンによるイベント起動](https://docs.github.com/en/actions/concepts/security/github_token)

対象は GitHub.com の公開・非公開リポジトリと、Enterprise Cloud の非公開・内部リポジトリです。ワークフローは Actions から渡される API URL を使い、GitHub ホストのランナーと現在の Issue Forms、REST、GraphQL を前提としています。Enterprise Server での利用可否は、サーバーのバージョン、利用可能なランナー、組織のポリシーによります。Enterprise Cloud と Enterprise Server は実環境での互換性が未検証です。
