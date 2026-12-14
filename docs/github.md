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
- **Pull request** uses an issue-specific branch and leaves merging to GitHub. Enable **Allow GitHub Actions to create and approve pull requests** where your policy permits it. Configure branch protection to require the generated `viaissue-verify` status check and require branches to be up to date before merging. The check rejects a candidate whose base or changed files differ from the receipt. A stale proposal requires a fresh request. Keep branch bypass and merge queues disabled for this strategy unless you have separately established equivalent protection. The CLI does not configure or verify the repository's branch rules. [Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository) · [Commit API](https://docs.github.com/en/graphql/reference/commits#createcommitonbranch)

`viaissue github setup` checks API access, current default-branch HEAD and locally generated output. Token permission to perform a future commit or PR is evaluated by GitHub when the write is attempted.

## Retry and recover

The Issue remains the source request. Run the ViaIssue workflow manually with its issue number, or use `viaissue github reconcile <issue>` from a clean, current checkout with `GITHUB_TOKEN` and `GITHUB_REPOSITORY=owner/repo`. The workflow supplies these variables automatically. Reconcile rechecks current approvals and looks for an existing receipt or PR before proposing another change. If many comments bury an approval, post the current approval command again.

The data and its issue-number receipt are committed together. When a write succeeds and notification fails, a retry can finish the notification and close the issue without repeating the write. In PR mode, the presence of a proposal leaves the Issue open. A merge that brings the receipt to the default branch allows ViaIssue to close it. Keep receipts when casually reverting data; deliberately replaying requires a new issue. Concurrency groups reduce simultaneous work on individual issues, and GitHub's expected-HEAD condition protects the direct branch from competing writes. The Actions queue can drop pending events, so reconcile by Issue number.

If GitHub rejects a write, inspect the workflow log and the current rules. If approved data is stale, regenerate the request against the current data and request approval again. If a PR has already been proposed, use a new issue to submit replacement data.

## Connect a build or deployment

A push made with the standard `GITHUB_TOKEN` generally does not start another push-triggered workflow or a GitHub Pages build. A newly opened ViaIssue PR can require a writer to approve its workflow run. To connect a deployment, use an explicit dispatch from a separate trusted automation step with the required Actions permission or a reusable workflow after a confirmed application. Give the build the applied default-branch revision and retain the deployment's existing authorization and checks. [GitHub token event behavior](https://docs.github.com/en/actions/concepts/security/github_token)

GitHub.com Public and Private repositories and Enterprise Cloud Private/Internal repositories are the target environments. The workflow uses the API URL supplied by Actions and assumes GitHub-hosted runners plus the current Issue Forms, REST and GraphQL features. Enterprise Server support depends on server version, runner availability and organizational policies. Live compatibility is unverified.
