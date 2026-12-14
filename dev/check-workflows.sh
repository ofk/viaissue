#!/bin/sh
set -eu

scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
cp -R examples/books/. "$scratch/"
node dist/cli.js --root "$scratch" validate
actionlint "$scratch/.github/workflows/viaissue.yml"
node --input-type=module - "$scratch/viaissue.yml" <<'NODE'
import { readFile, writeFile } from "node:fs/promises";
import { parse, stringify } from "yaml";
const path = process.argv[2];
const config = parse(await readFile(path, "utf8"));
config.persistence = { strategy: "pull-request", autoMerge: "squash" };
await writeFile(path, stringify(config));
NODE
node dist/cli.js --root "$scratch" generate
actionlint "$scratch"/.github/workflows/*.yml
