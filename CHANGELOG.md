# Changelog

English · [日本語](CHANGELOG.ja.md)

## 0.1.0

- Propose changes to Git-managed JSON through GitHub Issues and JSON Schema-based Issue Forms. Preview and apply the same requests locally through the CLI or plan them through the JavaScript and TypeScript API.
- Apply approved requests as direct commits or pull requests. Verify revisions and schemas before writing, and record applied Issues to support safe retries.
- Notify contributors and close Issues after direct commits or after pull requests land on the default branch.

GitHub.com testing covered direct commits in a Free private repository, and PR creation, manual merge and automatic Issue closure in a public repository. PR mode requires strict default-branch protection. GitHub auto-merge, Enterprise Cloud, and Enterprise Server still need live verification. See the [GitHub configuration guide](docs/github.md).
