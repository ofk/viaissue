# ViaIssue

English · [日本語](https://github.com/ofk/viaissue/blob/main/README.ja.md)

**Git-backed data, writable through issues.**

ViaIssue lets contributors propose changes to Git-managed JSON through GitHub Issues or schema-driven Issue Forms. It validates each change against JSON Schema and applies approved requests through a commit or pull request. You can preview the same changes locally with the CLI.

## Quick start

In the Git repository that will hold your data, run the following with Node.js 22 or later.

```sh
npm install -D viaissue
npx viaissue init
```

See the [getting started guide](https://github.com/ofk/viaissue/blob/main/docs/getting-started.md) to register a collection and preview your first change.

## Documentation

- [Getting started with the CLI](https://github.com/ofk/viaissue/blob/main/docs/getting-started.md)
- [Configuration, JSON Patch requests, and Issue Forms](https://github.com/ofk/viaissue/blob/main/docs/configuration.md)
- [GitHub settings by repository type, approvals, and recovery](https://github.com/ofk/viaissue/blob/main/docs/github.md)
- [JavaScript and TypeScript library usage](https://github.com/ofk/viaissue/blob/main/docs/library.md)
- [Books example with series, chapters, and sections](https://github.com/ofk/viaissue/blob/main/examples/books/README.md)
- [Release notes](https://github.com/ofk/viaissue/blob/main/CHANGELOG.md)

## Development

Run `mise run setup` to install locked dependencies and enable the Git hook. Run `mise run check` to check formatting, lint, build, tests, and generated workflows. See the [architecture decisions](https://github.com/ofk/viaissue/tree/main/dev/adr/).

## License

[MIT](https://github.com/ofk/viaissue/blob/main/LICENSE)
