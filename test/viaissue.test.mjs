import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import {
  diff,
  digest,
  jsonText,
  parseChange,
  plan,
  requestIssueUrl,
  revision,
} from "../dist/core.js";
import { answers, defineForm, formRequest } from "../dist/forms.js";
import { githubContext, runIssue } from "../dist/github.js";
import { reconcileOpen, verifyMerge } from "../dist/github-events.js";
import { safePath } from "../dist/project.js";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const call = (root, ...args) =>
  execFileSync(process.execPath, [cli, "--root", root, ...args], {
    encoding: "utf8",
  });
async function temporary(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "viaissue-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const schema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "string" },
      title: { type: "string", minLength: 1 },
      internal: { type: "boolean", readOnly: true },
    },
    required: ["id", "title"],
    additionalProperties: false,
  },
};
const data = [
  { id: "a", title: "First", internal: true },
  { id: "b", title: "Second" },
];

test("JSON Patch batches move, update and remove without mutating input", async () => {
  const request = {
    version: 1,
    collection: "books",
    revision: await revision(data),
    patch: [
      { op: "test", path: "/0/id", value: "a" },
      { op: "move", from: "/0", path: "/1" },
      { op: "replace", path: "/1/title", value: "Updated" },
      { op: "add", path: "/-", value: { id: "c", title: "Third" } },
      { op: "remove", path: "/0" },
    ],
  };
  const result = await plan(data, schema, request);
  assert.deepEqual(result.after, [
    { id: "a", title: "Updated", internal: true },
    { id: "c", title: "Third" },
  ]);
  assert.equal(data[0].title, "First");
  await assert.rejects(plan(result.after, schema, request), /Conflict/);
  await assert.rejects(
    plan(data, schema, {
      ...request,
      patch: [{ op: "remove", path: "/0/title" }],
    }),
    /Schema violation/,
  );
  await assert.rejects(
    plan(data, schema, {
      ...request,
      patch: [{ op: "add", path: "/0/__proto__/x", value: 1 }],
    }),
    /Unsafe/,
  );
  await assert.rejects(
    plan(data, schema, { ...request, patch: [{ op: "remove", path: "/00" }] }),
    /failed/,
  );
  const after = [{ id: "a", title: "Better" }];
  assert.deepEqual(
    (await plan(data, schema, await diff("books", data, after))).after,
    after,
  );
});

test("nested form resolves stable IDs and preserves omitted fields", async () => {
  const sections = structuredClone(data);
  const nested = { chapters: [{ id: "ch", sections }] };
  const nestedSchema = {
    type: "object",
    properties: {
      chapters: {
        type: "array",
        items: {
          type: "object",
          properties: { id: { type: "string" }, sections: schema },
        },
      },
    },
  };
  const config = {
    collection: "books",
    target: "/chapters/*/sections",
    operations: ["update"],
    fields: ["title"],
  };
  const form = await defineForm("section", config, nestedSchema, "update");
  const text = `### ${form.revisionLabel}\n\n${await revision(nested)}\n\n### Parent 1 ID\n\nch\n\n### Record ID\n\na\n\n### ${form.fields[0].label}\n\n"Updated"`;
  const parsed = answers(text);
  const result = await plan(
    nested,
    nestedSchema,
    await formRequest(form, parsed, nested),
  );
  assert.deepEqual(result.after.chapters[0].sections[0], {
    id: "a",
    title: "Updated",
    internal: true,
  });
  const newer = structuredClone(nestedSchema);
  newer.properties.chapters.items.properties.sections.items.properties.title.title =
    "New title";
  const changed = await defineForm("section", config, newer, "update");
  await assert.rejects(formRequest(changed, parsed, nested), /outdated/);
  await assert.rejects(
    defineForm(
      "section",
      { ...config, fields: ["internal"] },
      nestedSchema,
      "update",
    ),
    /read-only/,
  );
});

test("CLI init is repeatable and local plan never writes data", async (t) => {
  const root = await temporary(t);
  await mkdir(join(root, ".github", "workflows"), { recursive: true });
  await writeFile(
    join(root, ".github", "workflows", "other.yml"),
    "existing\n",
  );
  call(root, "init");
  call(root, "init");
  call(root, "scaffold", "data", "books");
  call(root, "generate", "--check");
  call(root, "validate");
  await writeFile(join(root, "after.json"), jsonText(data));
  const request = call(
    root,
    "diff",
    "books",
    join(root, "after.json"),
    "--markdown",
  );
  const path = join(root, "request.md");
  await writeFile(path, request);
  call(root, "plan", path);
  assert.equal(
    await readFile(join(root, "data", "books.json"), "utf8"),
    "[]\n",
  );
  call(root, "apply", path);
  assert.deepEqual(
    JSON.parse(await readFile(join(root, "data", "books.json"), "utf8")),
    data,
  );
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "apply", path]).status,
    1,
  );
  assert.equal(
    await readFile(join(root, ".github", "workflows", "other.yml"), "utf8"),
    "existing\n",
  );
  const managed = join(root, ".github", "workflows", "viaissue.yml");
  await writeFile(managed, "edited\n");
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "generate"]).status,
    1,
  );
  assert.equal(await readFile(managed, "utf8"), "edited\n");
});

test("repository path guards reject traversal and file and directory symlinks", async (t) => {
  const root = await temporary(t);
  await mkdir(join(root, "data"));
  await writeFile(join(root, "outside.json"), "{}");
  await symlink("../outside.json", join(root, "data", "link.json"));
  await symlink("data", join(root, "link-dir"));
  for (const path of [
    "../escape.json",
    "data/link.json",
    "link-dir/link.json",
    ".git/config",
    "data\\escape.json",
  ]) {
    await assert.rejects(safePath(root, path), /Unsafe/);
  }
});

function fakeGitHub(root, head, issue) {
  const messages = [];
  const state = {
    commits: 0,
    posts: 0,
    conflict: false,
    branch: undefined,
    pr: undefined,
    approval: "",
    failClose: false,
  };
  const author = { type: "User", login: "author" };
  const context = {
    root,
    head,
    repository: "ofk/example",
    api: {
      async call(route, params) {
        if (route.endsWith("/issues/{issue_number}") && route.startsWith("GET"))
          return { ...issue, user: author };
        if (route.endsWith("/permission"))
          return {
            permission: params.username === "writer" ? "write" : "read",
          };
        if (route === "GET /repos/{owner}/{repo}")
          return {
            default_branch: "main",
            private: true,
            allow_auto_merge: true,
            allow_squash_merge: true,
          };
        if (route.endsWith("/rules/branches/{branch}")) {
          return (
            state.rules ?? [
              {
                type: "required_status_checks",
                parameters: {
                  strict_required_status_checks_policy: true,
                  required_status_checks: [{ context: "viaissue-verify" }],
                },
              },
            ]
          );
        }
        if (route.endsWith("/branches/{branch}/protection")) {
          throw Object.assign(new Error("forbidden"), { status: 403 });
        }
        if (route.endsWith("/commits/{ref}")) {
          return {
            parents: [{ sha: state.candidateBase ?? head }],
            files: state.files.map((file) => ({
              filename: file.path,
              status: file.path.startsWith(".github/") ? "added" : "modified",
            })),
          };
        }
        if (route === "GET /repos/{owner}/{repo}/issues") {
          return [
            { ...issue, number: 1 },
            { ...issue, number: 2 },
            { ...issue, number: 3, pull_request: {} },
            { ...issue, number: 4, body: "unrelated" },
          ];
        }
        if (
          route.endsWith("/issues/{issue_number}/comments") &&
          route.startsWith("GET")
        )
          return [];
        if (route.endsWith("/git/ref/{ref}")) {
          if (params.ref === "heads/main") return { object: { sha: head } };
          if (!state.branch)
            throw Object.assign(new Error("missing"), { status: 404 });
          return { object: { sha: state.branch } };
        }
        if (
          route === "GET /repos/{owner}/{repo}/issues/comments/{comment_id}"
        ) {
          return {
            body: state.approval,
            user: { type: "User", login: "writer" },
          };
        }
        if (route.startsWith("POST") && route.endsWith("/comments")) {
          messages.push(params.body);
          return {};
        }
        if (route === "POST /graphql") {
          if (params.query.includes("enablePullRequestAutoMerge")) {
            assert.deepEqual(params.variables.input, {
              expectedHeadOid: state.branch,
              pullRequestId: "node-11",
              mergeMethod: "SQUASH",
            });
            state.enabled = (state.enabled ?? 0) + 1;
            state.pr.auto_merge = { merge_method: "squash" };
            return {
              data: {
                enablePullRequestAutoMerge: { pullRequest: { id: "node-11" } },
              },
            };
          }
          assert.equal(params.variables.input.expectedHeadOid, head);
          if (state.conflict) return { errors: ["stale"] };
          const input = params.variables.input;
          state.commits++;
          state.additions = input.fileChanges.additions;
          if (input.branch.branchName !== "main") {
            state.branch = "b".repeat(40);
            state.files = input.fileChanges.additions;
          } else {
            for (const file of input.fileChanges.additions) {
              if (!file.path.startsWith(".github/viaissue/receipts/")) continue;
              await mkdir(join(root, ".github", "viaissue", "receipts"), {
                recursive: true,
              });
              await writeFile(
                join(root, file.path),
                Buffer.from(file.contents, "base64"),
              );
            }
          }
          return {
            data: {
              createCommitOnBranch: {
                commit: { url: "https://example.test/commit" },
              },
            },
          };
        }
        if (route.startsWith("PATCH")) {
          if (state.failClose) throw new Error("close failed");
          issue.state = "closed";
          return {};
        }
        if (route.endsWith("/contents/{path}")) {
          const file = state.files?.find((file) => file.path === params.path);
          if (!file) throw Object.assign(new Error("missing"), { status: 404 });
          return { content: file.contents, encoding: "base64" };
        }
        if (route === "POST /repos/{owner}/{repo}/git/refs") {
          state.branch = head;
          return {};
        }
        if (route === "GET /repos/{owner}/{repo}/pulls")
          return state.pr ? [state.pr] : [];
        if (route === "POST /repos/{owner}/{repo}/pulls") {
          state.posts++;
          state.pr = {
            number: 11,
            node_id: "node-11",
            state: "open",
            head: { sha: state.branch },
          };
          return state.pr;
        }
        throw new Error(`Unexpected route ${route}`);
      },
    },
  };
  return { context, messages, state, author };
}

async function githubProject(t, mode, strategy = "commit") {
  const root = await temporary(t);
  call(root, "init");
  call(root, "scaffold", "data", "books");
  const configPath = join(root, "viaissue.yml");
  const config = (await readFile(configPath, "utf8"))
    .replace("trusted", mode)
    .replace("strategy: commit", `strategy: ${strategy}`);
  await writeFile(configPath, config);
  const request = await diff("books", [], data);
  const issue = {
    state: "open",
    body: `<!-- viaissue:request -->\n\n\`\`\`json\n${jsonText(request)}\`\`\`\n`,
  };
  return { issue, ...fakeGitHub(root, "a".repeat(40), issue) };
}

test("trusted policy queues readers and automatically applies writers", async (t) => {
  const { context, author, state } = await githubProject(t, "trusted");
  assert.equal(await runIssue(context, { issue: 1 }), "awaiting-approval");
  assert.equal(state.commits, 0);
  author.login = "writer";
  assert.equal(await runIssue(context, { issue: 1 }), "applied");
  assert.equal(state.commits, 1);
});

test("manual approval is bound to the live issue and plan", async (t) => {
  const { context, author, issue, messages, state } = await githubProject(
    t,
    "manual",
  );
  author.login = "writer";
  assert.equal(await runIssue(context, { issue: 1 }), "awaiting-approval");
  state.approval = messages.at(-1).match(/\/viaissue approve [a-f0-9]{64}/)[0];
  issue.body += "\nA body edit.";
  assert.equal(
    await runIssue(context, { issue: 1, approvalId: 2 }),
    "awaiting-approval",
  );
  assert.equal(state.commits, 0);
  state.approval = messages.at(-1).match(/\/viaissue approve [a-f0-9]{64}/)[0];
  assert.equal(await runIssue(context, { issue: 1, approvalId: 3 }), "applied");
  assert.equal(state.commits, 1);
});

test("open policy retries a rejected write and recovers without double application", async (t) => {
  const { context, issue, state } = await githubProject(t, "open");
  state.conflict = true;
  await assert.rejects(runIssue(context, { issue: 1 }), /Commit rejected/);
  state.conflict = false;
  state.failClose = true;
  await assert.rejects(runIssue(context, { issue: 1 }), /close failed/);
  assert.equal(state.commits, 1);
  assert.equal(issue.state, "open");
  state.failClose = false;
  assert.equal(
    await runIssue(context, { issue: 1, reconcile: true }),
    "applied",
  );
  assert.equal(state.commits, 1);
  assert.equal(issue.state, "closed");
});

test("PR creation leaves issue open and a rerun reuses the proposal", async (t) => {
  const { context, issue, state } = await githubProject(
    t,
    "open",
    "pull-request",
  );
  assert.equal(await runIssue(context, { issue: 1 }), "proposed");
  assert.equal(
    await runIssue(context, { issue: 1, reconcile: true }),
    "proposed",
  );
  assert.equal(state.posts, 1);
  assert.equal(state.commits, 1);
  assert.equal(issue.state, "open");
});

test("schema evolution refreshes versioned forms and removes only owned obsolete templates", async (t) => {
  const root = await temporary(t);
  call(root, "init");
  call(root, "scaffold", "data", "books");
  const configPath = join(root, "viaissue.yml");
  const schemaPath = join(root, "schemas", "books.schema.json");
  const formsPath = join(root, ".github", "ISSUE_TEMPLATE");
  const formPath = join(formsPath, "viaissue-form-book-update.yml");
  const original = await readFile(configPath, "utf8");
  await writeFile(schemaPath, jsonText(schema));
  await writeFile(
    configPath,
    original +
      "\nforms:\n  book:\n    collection: books\n    target: ''\n    operations: [update]\n    fields: [title]\n",
  );
  call(root, "generate", "forms");
  const first = await readFile(formPath, "utf8");
  const newer = structuredClone(schema);
  newer.items.properties.title.title = "Updated heading";
  await writeFile(schemaPath, jsonText(newer));
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "validate"]).status,
    1,
  );
  call(root, "generate");
  assert.notEqual(await readFile(formPath, "utf8"), first);
  call(root, "validate");
  await writeFile(join(formsPath, "other.md"), "other");
  await writeFile(configPath, original);
  call(root, "generate");
  await assert.rejects(readFile(formPath), { code: "ENOENT" });
  assert.equal(await readFile(join(formsPath, "other.md"), "utf8"), "other");
});

test("a failed batch cannot write partial results and a concurrent request can apply only once", async (t) => {
  const root = await temporary(t);
  call(root, "init");
  call(root, "scaffold", "data", "books");
  const path = join(root, "data", "books.json");
  const request = await diff("books", [], data);
  const invalid = join(root, "invalid.json");
  await writeFile(
    invalid,
    jsonText({
      ...request,
      patch: [...request.patch, { op: "remove", path: "/9" }],
    }),
  );
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "apply", invalid]).status,
    1,
  );
  assert.equal(await readFile(path, "utf8"), "[]\n");
  const valid = join(root, "valid.json");
  await writeFile(valid, jsonText(request));
  const { spawn } = await import("node:child_process");
  const apply = () =>
    new Promise((resolve) => {
      spawn(process.execPath, [cli, "--root", root, "apply", valid], {
        stdio: "ignore",
      }).on("exit", resolve);
    });
  assert.deepEqual((await Promise.all([apply(), apply()])).sort(), [0, 1]);
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), data);
});

test("PR merge validation rejects stale bases and additional changed files", async (t) => {
  const root = await temporary(t);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=ViaIssue Test",
        "-c",
        "user.email=viaissue@example.test",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  git("init", "-b", "main");
  call(root, "init");
  call(root, "scaffold", "data", "books");
  git("add", ".");
  git("commit", "-m", "base");
  const base = git("rev-parse", "HEAD");
  const file = "data/books.json";
  const after = jsonText(data);
  git("checkout", "-b", "proposal");
  await writeFile(join(root, file), after);
  await mkdir(join(root, ".github", "viaissue", "receipts"));
  await writeFile(
    join(root, ".github", "viaissue", "receipts", "1.json"),
    jsonText({
      issue: 1,
      base,
      file,
      dataHash: await digest(after),
    }),
  );
  git("add", ".");
  git("commit", "-m", "proposal");
  const proposal = git("rev-parse", "HEAD");
  git("checkout", "--detach", base);
  git("merge", "--no-ff", "--no-edit", proposal);
  const eventPath = join(root, "event.json");
  const event = {
    repository: { default_branch: "main" },
    pull_request: {
      base: { ref: "main", sha: base },
      head: {
        ref: "viaissue/issue-1",
        sha: proposal,
        repo: { full_name: "ofk/example" },
      },
    },
  };
  const saved = {
    GITHUB_EVENT_PATH: process.env.GITHUB_EVENT_PATH,
    GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  };
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.GITHUB_EVENT_PATH = eventPath;
  process.env.GITHUB_REPOSITORY = "ofk/example";
  await writeFile(eventPath, jsonText(event));
  await verifyMerge(root);
  git("checkout", "proposal");
  await writeFile(join(root, "unrelated"), "unexpected");
  git("add", "unrelated");
  git("commit", "-m", "additional file");
  event.pull_request.head.sha = git("rev-parse", "HEAD");
  git("checkout", "--detach", base);
  git("merge", "--no-ff", "--no-edit", event.pull_request.head.sha);
  await writeFile(eventPath, jsonText(event));
  await assert.rejects(verifyMerge(root), /exactly/);
  event.pull_request.base.sha = "a".repeat(40);
  await writeFile(eventPath, jsonText(event));
  await assert.rejects(verifyMerge(root), /candidate differs|stale/);
});

test("auto-merge requires the strict branch check and pins the approved proposal head", async (t) => {
  const { context, issue, state } = await githubProject(
    t,
    "open",
    "pull-request",
  );
  const settings = join(context.root, "viaissue.yml");
  await writeFile(
    settings,
    (await readFile(settings, "utf8")).replace(
      "strategy: pull-request",
      "strategy: pull-request\n  autoMerge: squash",
    ),
  );
  state.rules = [];
  await assert.rejects(
    runIssue(context, { issue: 1 }),
    /PR safety could not be verified/,
  );
  assert.equal(state.posts, 0);
  delete state.rules;
  assert.equal(await runIssue(context, { issue: 1 }), "proposed");
  assert.equal(state.enabled, 1);
  assert.equal(issue.state, "open");
  assert.equal(
    await runIssue(context, { issue: 1, reconcile: true }),
    "proposed",
  );
  assert.equal(state.enabled, 1);
  state.candidateBase = "c".repeat(40);
  await assert.rejects(
    runIssue(context, { issue: 1, reconcile: true }),
    /no longer matches/,
  );
});

test("bulk recovery skips unrelated issues and keeps ordinary approval checks", async (t) => {
  const { context, state, messages } = await githubProject(t, "trusted");
  const results = await reconcileOpen(context, () =>
    assert.fail("unexpected refresh"),
  );
  assert.deepEqual(results, [
    { issue: 1, result: "awaiting-approval" },
    { issue: 2, result: "awaiting-approval" },
  ]);
  assert.equal(state.commits, 0);
  assert.equal(messages.length, 0);
});

test("generation resumes from its journal without taking ownership of another file", async (t) => {
  const root = await temporary(t);
  call(root, "init");
  const managed = ".github/workflows/viaissue.yml";
  const journal = join(root, ".github/viaissue/generation-pending.json");
  const expected = await readFile(join(root, managed), "utf8");
  const interim = "# ViaIssue recovery fixture\n";
  await writeFile(join(root, managed), interim);
  await writeFile(
    journal,
    jsonText({ observed: {}, intended: { [managed]: await digest(interim) } }),
  );
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "validate"]).status,
    1,
  );
  call(root, "generate");
  assert.equal(await readFile(join(root, managed), "utf8"), expected);
  await assert.rejects(readFile(journal), { code: "ENOENT" });
  call(root, "validate");
});

test("multi-collection plans validate together and interrupted writes can roll back", async (t) => {
  const root = await temporary(t);
  call(root, "init");
  call(root, "scaffold", "data", "books");
  call(root, "scaffold", "data", "links");
  const batch = {
    version: 1,
    changes: [
      await diff("books", [], data),
      await diff("links", [], [{ title: "Links" }]),
    ],
  };
  const path = join(root, "batch.json");
  const booksPath = join(root, "data/books.json");
  const linksPath = join(root, "data/links.json");
  await writeFile(path, jsonText(batch));
  assert.equal(
    JSON.parse(call(root, "plan", path, "--json")).changes.length,
    2,
  );
  assert.equal(await readFile(booksPath, "utf8"), "[]\n");
  const stale = structuredClone(batch);
  stale.changes[1].revision = "a".repeat(64);
  await writeFile(path, jsonText(stale));
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "apply", path]).status,
    1,
  );
  assert.equal(await readFile(booksPath, "utf8"), "[]\n");
  assert.equal(await readFile(linksPath, "utf8"), "[]\n");
  await writeFile(path, jsonText(batch));

  const first = jsonText(data);
  const second = jsonText([{ title: "Links" }]);
  const journal = join(root, ".viaissue-apply.json");
  await writeFile(
    journal,
    jsonText([
      { path: "data/books.json", before: "[]\n", after: first },
      { path: "data/links.json", before: "[]\n", after: second },
    ]),
  );
  await writeFile(booksPath, first);
  assert.equal(
    spawnSync(process.execPath, [cli, "--root", root, "apply", path]).status,
    1,
  );
  call(root, "apply", "--recover");
  assert.equal(await readFile(booksPath, "utf8"), "[]\n");
  assert.equal(await readFile(linksPath, "utf8"), "[]\n");
  await assert.rejects(readFile(journal), { code: "ENOENT" });
  call(root, "apply", path);
  assert.equal(await readFile(booksPath, "utf8"), first);
  assert.equal(await readFile(linksPath, "utf8"), second);
});

test("GitHub persists a multi-collection request and receipt in one commit", async (t) => {
  const { context, state, issue } = await githubProject(t, "open");
  call(context.root, "scaffold", "data", "links");
  const batch = {
    version: 1,
    changes: [
      await diff("books", [], data),
      await diff("links", [], [{ title: "Links" }]),
    ],
  };
  issue.body = `<!-- viaissue:request -->\n\n\`\`\`json\n${jsonText(batch)}\`\`\`\n`;
  assert.equal(await runIssue(context, { issue: 1 }), "applied");
  assert.equal(state.commits, 1);
  assert.deepEqual(
    state.additions.map((file) => file.path),
    ["data/books.json", "data/links.json", ".github/viaissue/receipts/1.json"],
  );
  const receipt = JSON.parse(
    Buffer.from(state.additions[2].contents, "base64"),
  );
  assert.deepEqual(
    receipt.files.map((item) => item.file),
    ["data/books.json", "data/links.json"],
  );
});

test("UUID create forms produce a stable schema-valid ID for the same answers", async () => {
  const config = {
    collection: "books",
    target: "",
    operations: ["add"],
    fields: ["title"],
    idStrategy: "uuid",
  };
  const modern = structuredClone(schema);
  modern.$schema = "https://json-schema.org/draft/2020-12/schema";
  modern.items.properties.id.format = "uuid";
  const form = await defineForm("books", config, modern, "add");
  assert.equal(
    form.body.some((control) => control.id === "record"),
    false,
  );
  const input = new Map([
    [form.revisionLabel, await revision([])],
    [form.fields[0].label, "New series"],
  ]);
  const first = await formRequest(form, input, []);
  const second = await formRequest(form, input, []);
  assert.deepEqual(first, second);
  const { after } = await plan([], modern, first);
  assert.match(
    after[0].id,
    /^[a-f0-9]{8}-[a-f0-9]{4}-8[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
  );
});

test("bulk recovery refreshes the checkout after a direct write advances the branch", async (t) => {
  const first = await githubProject(t, "open");
  const second = await githubProject(t, "open");
  second.context.head = "d".repeat(40);
  const firstApi = first.context.api.call.bind(first.context.api);
  const secondApi = second.context.api.call.bind(second.context.api);
  first.context.api.call = (route, params) => {
    if (
      route.endsWith("/git/ref/{ref}") &&
      params.ref === "heads/main" &&
      first.state.commits
    ) {
      return { object: { sha: second.context.head } };
    }
    return firstApi(route, params);
  };
  second.context.api.call = (route, params) => {
    if (route.endsWith("/git/ref/{ref}") && params.ref === "heads/main") {
      return { object: { sha: second.context.head } };
    }
    if (route === "POST /graphql") {
      assert.equal(params.variables.input.expectedHeadOid, second.context.head);
      second.state.commits++;
      return {
        data: {
          createCommitOnBranch: {
            commit: { url: "https://example.test/second" },
          },
        },
      };
    }
    return secondApi(route, params);
  };
  assert.deepEqual(
    await reconcileOpen(first.context, (head) => {
      assert.equal(head, second.context.head);
      return Promise.resolve(second.context);
    }),
    [
      { issue: 1, result: "applied" },
      { issue: 2, result: "applied" },
    ],
  );
  assert.equal(first.state.commits, 1);
  assert.equal(second.state.commits, 1);
});

test("init accepts scripted policies and prefilled issue URLs round-trip requests", async (t) => {
  const root = await temporary(t);
  call(root, "init", "--policy", "manual", "--strategy", "pull-request");
  const config = await readFile(join(root, "viaissue.yml"), "utf8");
  assert.match(config, /mode: manual/);
  assert.match(config, /strategy: pull-request/);
  assert.equal(
    spawnSync(process.execPath, [
      cli,
      "--root",
      root,
      "init",
      "--policy",
      "open",
    ]).status,
    1,
  );
  assert.equal(await readFile(join(root, "viaissue.yml"), "utf8"), config);
  const request = await diff("books", [], data);
  const url = requestIssueUrl("https://github.example/ofk/books", request);
  assert.equal(url.pathname, "/ofk/books/issues/new");
  assert.equal(url.searchParams.get("template"), "viaissue-json.md");
  assert.deepEqual(parseChange(url.searchParams.get("body")), request);
});

test("GitHub transport separates Enterprise REST and GraphQL endpoints", async (t) => {
  const defaults = {
    GITHUB_REPOSITORY: "ofk/example",
    GITHUB_TOKEN: "test-token",
    GITHUB_API_URL: "https://github.example/api/v3",
    GITHUB_GRAPHQL_URL: "https://github.example/api/graphql",
  };
  const saved = Object.fromEntries(
    Object.keys(defaults).map((key) => [key, process.env[key]]),
  );
  const fetch = globalThis.fetch;
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    globalThis.fetch = fetch;
  });
  Object.assign(process.env, defaults);
  const calls = [];
  globalThis.fetch = async (input, init) => {
    calls.push({ url: String(input), method: init.method, body: init.body });
    return Response.json({ ok: true });
  };
  const root = await temporary(t);
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=ViaIssue Test",
        "-c",
        "user.email=viaissue@example.test",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      { cwd: root, stdio: "ignore" },
    );
  git("init", "-b", "main");
  git("commit", "--allow-empty", "-m", "fixture");
  const { api } = githubContext(root);
  await api.call("GET /repos/{owner}/{repo}");
  await api.call("POST /graphql", { query: "{ viewer { login } }" });
  assert.equal(calls[0].url, "https://github.example/api/v3/repos/ofk/example");
  assert.equal(calls[1].url, "https://github.example/api/graphql");
  assert.deepEqual(JSON.parse(calls[1].body), {
    query: "{ viewer { login } }",
  });
});

test("automatic finalization closes only issues with a committed receipt", async (t) => {
  const { context, state, issue, messages } = await githubProject(
    t,
    "open",
    "pull-request",
  );
  assert.equal(
    await runIssue(context, { issue: 2, receiptOnly: true }),
    "ignored",
  );
  const directory = join(context.root, ".github", "viaissue", "receipts");
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, "1.json"), jsonText({ issue: 1 }));
  assert.deepEqual(
    await reconcileOpen(context, () => assert.fail("unexpected refresh"), true),
    [{ issue: 1, result: "applied" }],
  );
  assert.equal(issue.state, "closed");
  assert.equal(messages.length, 1);
  assert.equal(state.commits, 0);
  assert.equal(state.posts, 0);
  assert.equal(
    await runIssue(context, { issue: 2, receiptOnly: true }),
    "ignored",
  );
});
