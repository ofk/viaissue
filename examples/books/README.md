# Books example

English · [日本語](README.ja.md)

This collection stores series, chapters and sections in a single JSON file. The schema and config expose three separate Issue Forms without changing how the content is stored.

From the ViaIssue source directory, build and inspect the example.

```sh
npm run build
node dist/cli.js --root examples/books generate --check
node dist/cli.js --root examples/books validate
node dist/cli.js --root examples/books plan examples/books/requests/reorder.json --json
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md --json
node dist/cli.js --root examples/books plan examples/books/requests/site-update.json --json
```

The reorder request moves a chapter and a section in one batch. The form request changes the body of the `welcome` section using the parent IDs `handbook` and `intro`. `site-update.json` updates the section and a related resource in separate collections with one request. Run `apply` in a copy of the example to persist a change. After applying one request, regenerate the remaining request against the updated collection revision.

For a public instance, use `policy.mode: trusted` (as supplied) and review untrusted requests. For an Enterprise Cloud internal repository whose contributors should edit without human approval, change `policy.mode` to `open`. For an internal repository, `viaissue init --policy open` writes the policy explicitly when scaffolding a new configuration. Either policy can be combined with the `commit` or `pull-request` strategy.

An SSG can read `data/books.json` directly. For example, in an Astro page import that JSON file using its relative path, iterate series and chapters for routing, and render sections inside each chapter. Configure the build to consume the updated default branch using the repository's existing deployment workflow.
