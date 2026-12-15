# Operating ViaIssue on GitHub

Use the repository's default branch for ViaIssue configuration, its generated workflows, and managed data. Commit the npm lockfile. The writer checks out that branch, installs locked dependencies with scripts disabled and uses the repository's `GITHUB_TOKEN`. The default job needs Contents and Issues write access. PR mode additionally requests Pull requests write access. [GitHub token authentication](https://docs.github.com/en/actions/tutorials/authenticate-with-github_token)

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

GitHub.com Public and Private repositories and Enterprise Cloud Private/Internal repositories are the target environments. The workflow uses the API URL supplied by Actions and assumes GitHub-hosted runners plus the current Issue Forms, REST and GraphQL features. Enterprise Server support depends on server version, runner availability and organizational policies. Live compatibility is unverified.
