# Operating ViaIssue on GitHub

English · [日本語](ja/github.md)

Use the repository's default branch for ViaIssue configuration, its generated workflows, and managed data. Commit the npm lockfile. The writer checks out that branch, installs locked dependencies with scripts disabled and uses the repository's `GITHUB_TOKEN`. The default job needs Contents and Issues write access. PR mode additionally requests Pull requests write access. [GitHub token authentication](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)

## Configuration by GitHub.com environment

Use this table to decide what to enable. Enterprise private means a private repository on GitHub Enterprise Cloud.

| Feature                                      | Public (including Free)                                                    | Free private                                            | Enterprise private                                                          |
| -------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------- |
| Issue submission, approval and direct commit | Available if the writer can update the default branch                      | Available if the writer can update the default branch   | Available if organization policy and branch rules permit the write          |
| ViaIssue PR creation and manual merge        | Available with the strict PR settings below                                | Unavailable because ViaIssue requires branch protection | Available with the strict PR settings below, subject to organization policy |
| GitHub auto-merge                            | Optional with PR mode                                                      | Unavailable                                             | Optional with PR mode, subject to organization policy                       |
| Result comment and Issue closure             | In the direct-commit run, or after PR merge via the default-branch receipt | In the direct-commit run                                | In the direct-commit run, or after PR merge via the default-branch receipt  |

Private repositories on **GitHub Pro or Team** also support the required branch protection. GitHub Enterprise Server compatibility depends on version and runner configuration. [Branch protection availability](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches) · [Auto-merge availability](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/incorporating-changes-from-a-pull-request/automatically-merging-a-pull-request)

### Settings for each feature

| Feature                                  | GitHub setting or operator input                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Issue submission                         | Enable **Issues** in **Settings → General → Features**. Enable GitHub Actions and allow the checkout and setup-node actions used by the generated workflows.                                                                                                                                                                                                                                                                               |
| Issue approval                           | Set `policy.mode: trusted` or `manual` in `viaissue.yml`. When ViaIssue requests approval, a repository writer reviews the plan and posts the exact `/viaissue approve <digest>` command from that Issue. For an intentionally open contribution policy, set `policy.mode: open`.                                                                                                                                                          |
| Direct commit                            | Set `persistence.strategy: commit`. The writer job needs **Contents: write** and **Issues: write**. Default-branch rules must permit its commit. A rule requiring changes through PRs prevents this strategy from writing.                                                                                                                                                                                                                 |
| PR creation and manual merge             | Set `persistence.strategy: pull-request` and regenerate. In **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests**. Target the default branch with an **Active** ruleset. Require **viaissue-verify** from **GitHub Actions** and enable **Require branches to be up to date before merging**. Leave the bypass list empty and merge queues disabled for this setup. |
| PR checks                                | If the PR shows **Approve workflows to run**, a repository writer selects it, then waits for the required checks before merging. This is a separate action from approving the ViaIssue plan on the Issue.                                                                                                                                                                                                                                  |
| PR auto-merge                            | In **Settings → General → Pull Requests**, enable **Allow auto-merge** and the desired merge method. Set `persistence.autoMerge` to `merge`, `squash`, or `rebase`, then regenerate. All PR requirements still apply.                                                                                                                                                                                                                      |
| PR result notification and Issue closure | Regenerate the current workflow and commit it to the default branch. The notification job watches committed receipts and also scans for them on a schedule. It uses **Contents: read** and **Issues: write**, with no additional token or repository secret.                                                                                                                                                                               |

The generated workflows declare their job permissions. On Enterprise Cloud, check any inherited organization or enterprise policy if a repository option is unavailable or its setting has no effect. [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Creating rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository) · [Workflow approval for bot-created PRs](https://docs.github.com/en/actions/concepts/security/github_token)

**Verified on GitHub.com:** manual approval and direct commit on a Free private repository, plus manual PR merge and automatic post-merge notification and closure after switching the test repository to public. The table's Enterprise Cloud and native auto-merge entries describe supported configuration and still need live verification. [Direct commit](https://github.com/ofk/viaissue-e2e/issues/1) · [Public PR and notification](https://github.com/ofk/viaissue-e2e/issues/5)

## Choose a policy and a persistence strategy

| Policy    | Writer            | Other issue author |
| --------- | ----------------- | ------------------ |
| `trusted` | Automatic         | Approval required  |
| `open`    | Automatic         | Automatic          |
| `manual`  | Approval required | Approval required  |

A writer is a GitHub user whose current collaborator permission is write, maintain or admin. `trusted` is the default for any repository visibility. Explicitly selecting `open` allows ordinary contributors to modify registered data. The job logs when open policy is used on a public repository.

ViaIssue comments with an approval command for the current plan. Inspect the proposal against the commit in that comment using `viaissue plan issue.md --json`, then post the exact `/viaissue approve <digest>` command. ViaIssue looks up the comment author and the current issue body through the API. The digest covers the issue body, repository, issue number, default-branch HEAD and resolved change. A changed base branch can require renewed approval even if the collection itself is unchanged.

- **Commit** is the default. GitHub creates the commit only when the default branch still has the planned HEAD. Branch rules and token restrictions can reject this operation.
- **Pull request** uses an issue-specific branch and leaves merging to GitHub. Enable **Allow GitHub Actions to create and approve pull requests** where your policy permits it. Require the generated `viaissue-verify` status check from GitHub Actions, require branches to be up to date before merging, and keep branch bypass and merge queues disabled for ViaIssue's writer. The check rejects candidates whose base or changed files differ from their receipts. Prefer an active ruleset, which the default token can inspect. To inspect classic protection, the token may need Administration read permission. ViaIssue fails closed if the required protection cannot be verified. [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Rules API](https://docs.github.com/en/rest/repos/rules#get-rules-for-a-branch)

To opt into GitHub auto-merge, enable it in the repository and select an allowed merge method.

```yaml
persistence:
  strategy: pull-request
  autoMerge: squash
```

The other values are `merge` and `rebase`. ViaIssue checks the exact proposal and head SHA before enabling auto-merge. GitHub still enforces branch checks and any required reviews. If checks already permit a merge, ViaIssue can request it using the verified head SHA. A stale proposal requires a fresh request. [GitHub auto-merge](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/configuring-pull-request-merges/managing-auto-merge-for-pull-requests-in-your-repository)

`viaissue github setup` checks API access, current default-branch HEAD, locally generated output, and visible branch rules for the chosen strategy. It checks repository auto-merge settings when configured. GitHub evaluates the token's write privileges when a mutation is attempted. [Commit API](https://docs.github.com/en/graphql/reference/commits#createcommitonbranch)

## Retry and recover

The Issue remains the source request. Run the ViaIssue workflow manually with its issue number, or leave it blank to scan all open requests. The equivalents are:

```sh
viaissue github reconcile 42
viaissue github reconcile --all
```

Run these from a clean, current checkout with `GITHUB_TOKEN` and `GITHUB_REPOSITORY=owner/repo`. For GitHub Enterprise, set `GITHUB_API_URL`, `GITHUB_GRAPHQL_URL`, and `GITHUB_SERVER_URL` as well. Actions supplies these variables. Bulk reconciliation reports results by Issue number, refreshes the default-branch snapshot when necessary, and rechecks policies, approvals and revisions. Use the single-Issue command to post a fresh diagnostic or approval command on that Issue.

ViaIssue commits the data and its issue-number receipt together. A retry can finish notification and closure after a successful write without writing the data again. A PR proposal keeps its Issue open until the receipt reaches the default branch. A receipt added to the default branch triggers a notification job. That job only closes issues with a committed receipt and uses a token with read-only access to Contents. PR mode also checks outstanding receipts on a schedule, which covers GitHub-token merges and missed push events. Regenerate workflows after upgrading from a version that used `pull_request_target`. Keep receipts when reverting data and use a new Issue to replay an intended change. Concurrency groups reduce simultaneous work on an Issue. GitHub's expected-HEAD condition protects against competing writes even when events are dropped.

If GitHub rejects a write, inspect the workflow log and the current rules. If approved data is stale, regenerate the request against the current data and request approval again. If a PR has already been proposed, use a new issue to submit replacement data.

## Connect a build or deployment

A push made with the standard `GITHUB_TOKEN` generally does not start another push-triggered workflow or a GitHub Pages build. A newly opened ViaIssue PR can require a writer to approve its workflow run. Give the deployment workflow an explicit trigger, for example:

```yaml
on:
  workflow_dispatch:
    inputs:
      revision:
        description: Applied default-branch commit SHA
        required: true
        type: string
```

A trusted operator can dispatch it with `gh workflow run deploy.yml --ref main -f revision=<applied-sha>`. Replace `main` with your default branch. In automation, use the REST workflow-dispatch endpoint with Actions write permission after confirming the issue receipt is on the default branch. Check out `inputs.revision` only after confirming it belongs to that branch. A trusted orchestration workflow can also call an existing `workflow_call` build job with the verified revision. [GitHub token event behavior](https://docs.github.com/en/actions/concepts/security/github_token)

GitHub.com Public and Private repositories and Enterprise Cloud Private/Internal repositories are the target environments. The workflow uses the API URL supplied by Actions and assumes GitHub-hosted runners plus the current Issue Forms, REST and GraphQL features. Enterprise Server support depends on server version, runner availability and organizational policies. Live Enterprise Cloud and Enterprise Server compatibility is unverified.
