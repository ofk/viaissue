# ViaIssue

English · [日本語](README.ja.md)

**Git-backed data, writable through issues.**

ViaIssue lets contributors propose changes to Git-managed JSON through GitHub Issues or schema-driven Issue Forms. It validates each change against JSON Schema and applies approved requests through a commit or pull request. You can preview the same changes locally with the CLI.

## Try it

From this checkout, use Node.js 22 or later to preview a section edit in the sample project.

```sh
npm ci
npm run build
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md
```

The npm package is unpublished. [Install from a local tarball and set up your repository](docs/getting-started.md).

## Documentation

- [Getting started with the CLI](docs/getting-started.md)
- [Configuration, JSON Patch requests, and Issue Forms](docs/configuration.md)
- [GitHub settings by repository type, approvals, and recovery](docs/github.md)
- [JavaScript and TypeScript library usage](docs/library.md)
- [Books example with series, chapters, and sections](examples/books/README.md)

## Development

Run `mise run setup` to install locked dependencies and enable the Git hook. Run `mise run check` to check formatting, lint, build, tests, and generated workflows. See the [architecture decisions](dev/adr/).

## License

[MIT](LICENSE)
