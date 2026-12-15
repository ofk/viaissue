import { rm } from "node:fs/promises";
import { stringify } from "yaml";
import { digest, jsonText } from "./core.js";
import { defineForm } from "./forms.js";
import {
  collection,
  create,
  parseJson,
  read,
  replace,
  safePath,
  withLock,
} from "./project.js";
import type { Config } from "./project.js";

const templates = ".github/ISSUE_TEMPLATE";
const workflows = ".github/workflows";
// Commits of the official v6 tags at generation-tool release.
const checkout = "actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803";
const setupNode = "actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38";
const manifestPath = ".github/viaissue/generated.json";
const journalPath = ".github/viaissue/generation-pending.json";
const validPath =
  /^\.github\/(?:ISSUE_TEMPLATE\/viaissue-[a-z0-9-]+\.(?:yml|md)|workflows\/viaissue(?:-verify)?\.yml)$/;

function runSteps() {
  return [
    {
      uses: checkout,
      with: {
        ref: "${{ github.event.repository.default_branch || github.ref_name }}",
        "persist-credentials": false,
      },
    },
    {
      uses: setupNode,
      with: { "node-version": "24", "package-manager-cache": false },
    },
    { run: "npm ci --ignore-scripts" },
    {
      run: "./node_modules/.bin/viaissue github run",
      env: { GITHUB_TOKEN: "${{ github.token }}" },
    },
  ];
}

function workflow(settings: Config) {
  const pr = settings.persistence?.strategy === "pull-request";
  return {
    name: "ViaIssue",
    on: {
      issues: { types: ["opened", "edited", "reopened"] },
      issue_comment: { types: ["created"] },
      ...(pr
        ? {
            push: {
              branches: ["**"],
              paths: [".github/viaissue/receipts/*.json"],
            },
            schedule: [{ cron: "23,53 * * * *" }],
          }
        : {}),
      workflow_dispatch: {
        inputs: {
          issue: {
            description:
              "Issue number (leave empty to reconcile all open requests)",
            required: false,
            type: "string",
          },
        },
      },
    },
    permissions: {},
    jobs: {
      viaissue: {
        if: [
          "(github.event_name != 'workflow_dispatch' || github.ref == format('refs/heads/{0}', github.event.repository.default_branch))",
          "(github.event_name != 'issue_comment' || (!github.event.issue.pull_request && startsWith(github.event.comment.body, '/viaissue approve ')))",
          "(github.event_name != 'push' && github.event_name != 'schedule')",
        ].join(" && "),
        "runs-on": "ubuntu-latest",
        concurrency: {
          group:
            "viaissue-${{ github.event.inputs.issue || github.event.issue.number || 'reconcile-all' }}",
          "cancel-in-progress": false,
        },
        permissions: {
          contents: "write",
          issues: "write",
          ...(pr ? { "pull-requests": "write" } : {}),
        },
        steps: runSteps(),
      },
      ...(pr
        ? {
            finalize: {
              if: "github.event_name == 'schedule' || (github.event_name == 'push' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch))",
              "runs-on": "ubuntu-latest",
              concurrency: {
                group: "viaissue-reconcile-all",
                "cancel-in-progress": false,
              },
              permissions: { contents: "read", issues: "write" },
              steps: runSteps(),
            },
          }
        : {}),
    },
  };
}

function verifyWorkflow() {
  return {
    name: "ViaIssue merge validation",
    on: { pull_request: { types: ["opened", "synchronize", "reopened"] } },
    permissions: { contents: "read" },
    jobs: {
      "viaissue-verify": {
        name: "viaissue-verify",
        if: "startsWith(github.head_ref, 'viaissue/issue-')",
        "runs-on": "ubuntu-latest",
        steps: [
          {
            if: "github.event.pull_request.head.repo.full_name != github.repository",
            run: "printf '%s\n' 'ViaIssue proposals must come from this repository.' >&2\nexit 1",
          },
          {
            uses: checkout,
            with: {
              ref: "${{ github.event.pull_request.base.sha }}",
              path: "viaissue-base",
              "persist-credentials": false,
            },
          },
          {
            uses: checkout,
            with: {
              path: "viaissue-candidate",
              "persist-credentials": false,
              "fetch-depth": 2,
            },
          },
          {
            uses: setupNode,
            with: { "node-version": "24", "package-manager-cache": false },
          },
          {
            run: "npm ci --ignore-scripts",
            "working-directory": "viaissue-base",
          },
          {
            run: "./viaissue-base/node_modules/.bin/viaissue --root viaissue-candidate github verify-merge",
          },
        ],
      },
    },
  };
}

async function optionalRead(root: string, path: string) {
  return read(root, path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
}

function parseManifest(
  value: ReturnType<typeof parseJson>,
): Record<string, string> {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.entries(value).some(
      ([path, hash]) =>
        !validPath.test(path) ||
        typeof hash !== "string" ||
        !/^[a-f0-9]{64}$/.test(hash),
    )
  ) {
    throw new Error("Invalid ViaIssue generation manifest or journal");
  }
  return value as Record<string, string>;
}

export async function generated(
  root: string,
  settings: Config,
  mode: "write" | "check",
  formsOnly = false,
) {
  const run = async () => {
    const files = new Map<string, string>();
    const source = await optionalRead(root, manifestPath);
    const previous = parseManifest(
      source === undefined ? {} : parseJson(source),
    );
    const pending = await optionalRead(root, journalPath);
    if (pending !== undefined && (mode === "check" || formsOnly)) {
      throw new Error(
        "ViaIssue generation was interrupted. Run viaissue generate to resume.",
      );
    }
    const journalState =
      pending === undefined
        ? { observed: {}, intended: {} }
        : parseJson(pending);
    if (
      !journalState ||
      typeof journalState !== "object" ||
      Array.isArray(journalState) ||
      !Object.hasOwn(journalState, "observed") ||
      !Object.hasOwn(journalState, "intended")
    ) {
      throw new Error("Invalid ViaIssue generation journal");
    }
    const observed = parseManifest(journalState.observed);
    const intended = parseManifest(journalState.intended);
    if (!formsOnly) {
      files.set(
        `${workflows}/viaissue.yml`,
        "# Generated by ViaIssue\n" + stringify(workflow(settings)),
      );
      if (settings.persistence?.strategy === "pull-request") {
        files.set(
          `${workflows}/viaissue-verify.yml`,
          "# Generated by ViaIssue\n" + stringify(verifyWorkflow()),
        );
      }
    }
    files.set(
      `${templates}/viaissue-json.md`,
      `---
name: ViaIssue JSON request
about: Propose a change to repository data
---

<!-- viaissue:request -->

Paste the request from \`viaissue diff\` in the JSON block.

\`\`\`json
{}
\`\`\`
`,
    );
    const aliases = new Set<string>();
    for (const [name, form] of Object.entries(settings.forms ?? {}).sort(
      ([a], [b]) => a.localeCompare(b, "en"),
    )) {
      const { schema } = await collection(root, settings, form.collection);
      for (const operation of form.operations) {
        const definition = await defineForm(name, form, schema, operation);
        const path = `${templates}/viaissue-form-${name}-${operation}.yml`;
        if (aliases.has(path)) throw new Error("Duplicate generated form path");
        aliases.add(path);
        files.set(
          path,
          "# Generated by ViaIssue\n" +
            stringify({
              name: `${operation}: ${name}`,
              description: `Propose a ViaIssue change for ${name}`,
              body: definition.body,
            }),
        );
      }
    }
    const hashes: Record<string, string> = {};
    const existing: Record<string, string> = {};
    const changes: { path: string; actual?: string; desired?: string }[] = [];
    for (const path of [
      ...new Set([
        ...Object.keys(previous),
        ...Object.keys(observed),
        ...Object.keys(intended),
        ...files.keys(),
      ]),
    ].sort()) {
      if (formsOnly && path.startsWith(workflows)) {
        if (Object.hasOwn(previous, path))
          hashes[path] = String(previous[path]);
        continue;
      }
      const actual = await optionalRead(root, path);
      const desired = files.get(path);
      if (desired !== undefined) hashes[path] = await digest(desired);
      if (actual !== undefined) {
        const hash = await digest(actual);
        if (
          hash !== previous[path] &&
          hash !== observed[path] &&
          hash !== intended[path]
        ) {
          throw new Error(
            `Generated file is unowned or manually modified: ${path}`,
          );
        }
        existing[path] = hash;
      }
      if (actual !== desired) changes.push({ path, actual, desired });
    }
    const manifest = jsonText(hashes);
    if (mode === "check") {
      if (changes.length || manifest !== source)
        throw new Error(
          `Generated files are out of sync: ${changes.map((change) => change.path).join(", ") || manifestPath}`,
        );
      return;
    }
    if (changes.length === 0 && manifest === source && pending === undefined)
      return;
    // Remember the exact bytes of files that can be written before the ownership manifest.
    // Preserve an earlier journal entry only while its bytes are still on disk.
    const journal = jsonText({ observed: existing, intended: hashes });
    if (pending === undefined) await create(root, journalPath, journal);
    else if (pending !== journal)
      await replace(root, journalPath, journal, pending);
    for (const { path, actual, desired } of changes) {
      if (desired === undefined && actual !== undefined) {
        if ((await read(root, path)) !== actual)
          throw new Error(`Conflict: ${path} changed`);
        await rm(await safePath(root, path));
      } else if (desired !== undefined) {
        if (actual === undefined) await create(root, path, desired);
        else await replace(root, path, desired, actual);
      }
    }
    if (source === undefined) await create(root, manifestPath, manifest);
    else if (manifest !== source)
      await replace(root, manifestPath, manifest, source);
    await rm(await safePath(root, journalPath));
  };
  if (mode === "check") await run();
  else await withLock(root, run);
}
