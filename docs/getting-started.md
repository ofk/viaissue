# Getting started

English · [日本語](ja/getting-started.md)

Use Node.js 22 or later with npm. You can try ViaIssue with the [books example](../examples/books/README.md) or set it up in your own Git repository.

## Install and initialize

The package is currently unpublished. From the ViaIssue source checkout, run:

```sh
npm ci
npm pack
```

Then, from the repository that will hold your data, use the path to the tarball just created:

```sh
npm install -D /absolute/path/to/viaissue/viaissue-0.1.0.tgz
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

Choose a persistence strategy and follow the [settings for your repository type](github.md#configuration-by-githubcom-environment). Commit the configuration, data, schemas, generated files, and npm lockfile to the default branch. Before npm publication, make the tarball available to the runner. For example, copy it into your repository and install it with a relative path so the lockfile resolves it in CI. After publication the registry install command will be `npm install -D viaissue`.
