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
import { diff, digest, jsonText, plan, revision } from "../dist/core.js";
import { answers, defineForm, formRequest } from "../dist/forms.js";
import { runIssue, verifyMerge } from "../dist/github.js";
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
    formRequest(form, parsed, nested),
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
  assert.throws(() => formRequest(changed, parsed, nested), /outdated/);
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
          return { default_branch: "main", private: true };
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
          assert.equal(params.variables.input.expectedHeadOid, head);
          if (state.conflict) return { errors: ["stale"] };
          const input = params.variables.input;
          state.commits++;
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
          state.pr = { number: 11 };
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
  const eventPath = join(root, "event.json");
  const event = {
    repository: { default_branch: "main" },
    pull_request: {
      base: { ref: "main", sha: base },
      head: { ref: "viaissue/issue-1", repo: { full_name: "ofk/example" } },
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
  await writeFile(join(root, "unrelated"), "unexpected");
  git("add", "unrelated");
  git("commit", "-m", "additional file");
  await assert.rejects(verifyMerge(root), /exactly/);
  event.pull_request.base.sha = "a".repeat(40);
  await writeFile(eventPath, jsonText(event));
  await assert.rejects(verifyMerge(root), /stale/);
});
