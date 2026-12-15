# ViaIssue

**Git-backed data, writable through issues.**

ViaIssue validates and applies changes to JSON data in a Git repository. People can propose changes through GitHub Issues or schema-driven Issue Forms. GitHub Actions runs the same planner as the local CLI.

## Try it

Use Node.js 22 or later. While the npm package is unpublished, build and pack this checkout.

```sh
npm ci
npm pack
# From the repository that will hold the data:
npm install -D /absolute/path/to/viaissue/viaissue-0.1.0.tgz
npx viaissue init
npx viaissue scaffold data books
npx viaissue generate
npx viaissue validate
```

Use `viaissue init --interactive` to choose settings in a terminal, or pass `--policy` and `--strategy` in scripts. The default is `trusted` with direct commits.

After publication, the install command is `npm install -D viaissue`. For GitHub Actions before publication, make the locked package artifact accessible when the runner executes `npm ci`. A local absolute tarball path works for local evaluation only.

To register existing JSON and a schema, run `npx viaissue scaffold data books --file data/books.json --schema schemas/books.schema.json`. Scaffolded data, schemas and configuration belong to you. Commit the config, data, schema, generated files and npm lockfile to your repository to enable Actions.

## Work with a request

```sh
npx viaissue diff books proposed-books.json --markdown > issue.md
npx viaissue plan issue.md --json
npx viaissue apply issue.md
```

Paste the Markdown into a GitHub Issue for remote processing. `plan --json` includes the before and after data, the patch and its source revision. Use a batch request to validate and apply changes across multiple collections together. Only `apply` writes local collection data. Use `-` to read a request from stdin. Use `--root <directory>` when working with a project outside the current Git root.

After changing a schema or form definition, run `npx viaissue generate` and `npx viaissue validate`. Use `npx viaissue generate --check` in CI to detect stale output.

- [Configuration, requests, and forms](docs/configuration.md)
- [GitHub configuration by repository type](docs/github.md#configuration-by-githubcom-environment)
- [Example with series, chapters, and sections](examples/books/README.md)
- [Architecture decisions](dev/adr/0001-foundation.md)

## Library

```ts
import { diff, plan } from "viaissue";

const request = await diff("books", currentBooks, updatedBooks);
const { after } = await plan(currentBooks, booksSchema, request);
```

`viaissue` also exports `revision`, `parseChange`, `planBatch`, `requestMarkdown`, and `requestIssueUrl`. For short inputs, use `requestIssueUrl` to prefill a GitHub issue. Copy longer requests with `requestMarkdown`. `viaissue/forms` exports `defineForm`, `answers`, and the asynchronous `formRequest` for custom input adapters. The pure core and form modules use Web Crypto and have no filesystem dependencies. Browser use requires a bundler and a build configuration that permits Ajv's generated validators.

## Development

Use `mise run setup` to install the locked dependencies and enable the staged-file hook. Run `mise run check` for formatting, lint, build and tests. The tests use local files and a fake GitHub API. GitHub.com verification covers direct commits in a Free private repository and PR merges with automatic Issue closure in a public repository. Enterprise Cloud and Enterprise Server live runs are unverified.
