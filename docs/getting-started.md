# Getting started

English · [日本語](ja/getting-started.md)

Use Node.js 22 or later with npm. You can try ViaIssue with the [books example](../examples/books/README.md) or set it up in your own Git repository.

## Install and initialize

From the Git repository that will hold your data, install ViaIssue and initialize the project:

```sh
npm install -D viaissue
npx viaissue init
npx viaissue scaffold data books
npx viaissue generate
npx viaissue validate
```

The defaults are the `trusted` approval policy and direct commits. Use `npx viaissue init --interactive` to choose settings in a terminal, or pass `--policy` and `--strategy` in scripts. To register existing files in place of scaffolding sample data:

```sh
npx viaissue scaffold data books --file data/books.json --schema schemas/books.schema.json
```

## Preview and apply a change

For the empty `books` collection created above, make a proposed snapshot and turn it into an Issue request:

```sh
printf '%s\n' '[{"title":"Example book"}]' > proposed-books.json
npx viaissue diff books proposed-books.json --markdown > issue.md
npx viaissue plan issue.md --json
```

The plan includes the source revision, JSON Patch, and before and after data. Run `npx viaissue apply issue.md` to update the local collection. For a GitHub trial, submit the contents of `issue.md` as an Issue while the collection on the default branch still matches the source revision. After updating a schema or form definition, run `npx viaissue generate` and `npx viaissue validate`. Use `npx viaissue generate --check` in CI.

Use `-` to read request input from stdin, and `--root <directory>` to select a project outside the current Git root. See the [configuration guide](configuration.md) for multi-collection requests and generated forms.

## Enable GitHub Actions

Choose a persistence strategy and follow the [settings for your repository type](github.md#configuration-by-githubcom-environment). Commit the configuration, data, schemas, generated files, and npm lockfile to the default branch.

## Build from source

From a ViaIssue source checkout, preview a section edit in the sample project:

```sh
npm ci
npm run build
node dist/cli.js --root examples/books plan examples/books/requests/section-edit.md
```

For a source build, run `npm pack` in the ViaIssue checkout. Install the generated tarball with `npm install -D /path/to/package.tgz` in the repository that will hold the data. To use the tarball in GitHub Actions, keep it in that repository and install it using a relative path so the lockfile resolves it in CI.
