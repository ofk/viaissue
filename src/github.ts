import { request as octokit } from "@octokit/request";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { digest, jsonText, plan, schemaValidator } from "./core.js";
import { isIssueRequest, resolveInput } from "./input.js";
import { collection, config, read } from "./project.js";

type ApiParameters = Record<string, unknown>;
type Repository = { default_branch: string; private: boolean };
type User = { login: string; type: string };
type Issue = {
  body: string | null;
  state: string;
  user: User | null;
  pull_request?: unknown;
};
type Comment = { body: string; user: User | null };
type Pull = {
  number: number;
  html_url: string;
  state: string;
  head: { sha: string };
};
type Receipt = {
  issue: number;
  approval: string;
  base: string;
  dataHash: string;
  file: string;
};

export interface GitHubApi {
  call<T>(route: string, params?: ApiParameters): Promise<T>;
}

interface Context {
  root: string;
  repository: string;
  head: string;
  api: GitHubApi;
  verifyTracked?: (paths: string[]) => Promise<void>;
}

type Trigger = { issue: number; approvalId?: number; reconcile?: boolean };
const writers = new Set(["admin", "maintain", "write"]);
const approvalPattern = /^\/viaissue approve ([a-f0-9]{64})$/;
const issueNumber = (value: unknown): number => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1)
    throw new Error("Expected a positive issue number");
  return number;
};
const receiptFile = (issue: number) =>
  `.github/viaissue/receipts/${issue}.json`;
const sha = /^[a-f0-9]{40}$/;

function status(error: unknown) {
  return (error as { status?: number } | null)?.status;
}

function repoParts(repository: string) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    throw new Error("Invalid GITHUB_REPOSITORY");
  const [owner, repo] = repository.split("/");
  return { owner, repo };
}

function git(root: string, ...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
}

function gitHead(root: string) {
  return git(root, "rev-parse", "HEAD");
}

export function githubContext(root: string): Context {
  const repository = process.env.GITHUB_REPOSITORY ?? "";
  const parts = repoParts(repository);
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("GITHUB_TOKEN is required");
  const endpoint = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const client = octokit.defaults({
    baseUrl: endpoint,
    headers: { authorization: `Bearer ${token}` },
    request: {
      fetch: (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
        fetch(input, {
          ...init,
          redirect: "error",
          signal: AbortSignal.timeout(30_000),
        }),
    },
  });
  return {
    root,
    repository,
    head: gitHead(root),
    async verifyTracked(paths) {
      for (const path of paths) {
        const original = execFileSync("git", ["show", `HEAD:${path}`], {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
          maxBuffer: 8_100_000,
        });
        if (original !== (await read(root, path)))
          throw new Error("The GitHub checkout has uncommitted ViaIssue files");
      }
    },
    api: {
      async call<T>(route: string, params?: ApiParameters) {
        const result = await client(
          route,
          route === "POST /graphql" ? params : { ...parts, ...params },
        );
        return result.data as T;
      },
    },
  };
}

async function permission(api: GitHubApi, user: User | null) {
  if (user?.type !== "User") return false;
  const result = await api
    .call<{ permission: string }>(
      "GET /repos/{owner}/{repo}/collaborators/{username}/permission",
      { username: user.login },
    )
    .catch((error: unknown) => {
      if (status(error) === 404) return { permission: "none" };
      throw error;
    });
  return writers.has(result.permission);
}

export async function setupGitHub({ api, head }: Context) {
  const repo = await api.call<Repository>("GET /repos/{owner}/{repo}");
  const current = await api.call<{ object: { sha: string } }>(
    "GET /repos/{owner}/{repo}/git/ref/{ref}",
    {
      ref: `heads/${repo.default_branch}`,
    },
  );
  if (head !== current.object.sha)
    throw new Error(
      "Checkout the latest default branch before running ViaIssue",
    );
  return repo;
}

async function commit(
  context: Context,
  branch: string,
  base: string,
  files: { path: string; contents: string }[],
  issue: number,
) {
  type Response = {
    data?: { createCommitOnBranch?: { commit: { url: string } } };
    errors?: unknown[];
  };
  const result = await context.api.call<Response>("POST /graphql", {
    query: `mutation ($input: CreateCommitOnBranchInput!) {
      createCommitOnBranch(input: $input) { commit { url } }
    }`,
    variables: {
      input: {
        branch: {
          repositoryNameWithOwner: context.repository,
          branchName: branch,
        },
        expectedHeadOid: base,
        message: { headline: `ViaIssue: apply issue #${issue}` },
        fileChanges: {
          additions: files.map((file) => ({
            ...file,
            contents: Buffer.from(file.contents).toString("base64"),
          })),
        },
      },
    },
  });
  const url = result.data?.createCommitOnBranch?.commit.url;
  if (!url || result.errors?.length)
    throw new Error(
      "Commit rejected. Check branch rules, token permissions and concurrent changes, then reconcile.",
    );
  return url;
}

export async function runIssue(context: Context, trigger: Trigger) {
  const { api, root, head, repository } = context;
  const issue_number = issueNumber(trigger.issue);
  const issueParams = { issue_number };
  const fetchIssue = () =>
    api.call<Issue>(
      "GET /repos/{owner}/{repo}/issues/{issue_number}",
      issueParams,
    );
  const first = await fetchIssue();
  if (first.pull_request) return "ignored";
  const body = first.body ?? "";
  const branch = `viaissue/issue-${issue_number}`;
  const marker = receiptFile(issue_number);
  const notify = (body: string) =>
    api.call("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
      ...issueParams,
      body,
    });
  const close = () =>
    api.call("PATCH /repos/{owner}/{repo}/issues/{issue_number}", {
      ...issueParams,
      state: "closed",
      state_reason: "completed",
    });
  const receipt = await read(root, marker).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    },
  );
  if (receipt !== undefined) {
    await setupGitHub(context);
    if (first.state === "open") {
      await notify(
        "ViaIssue applied this request. Its receipt is present on the default branch.",
      );
      await close();
    }
    return "applied";
  }
  if (
    first.state !== "open" ||
    !isIssueRequest(body) ||
    first.user?.type !== "User"
  )
    return "ignored";
  const repo = await setupGitHub(context);
  await context.verifyTracked?.(["viaissue.yml"]);
  const settings = await config(root);
  const mode = settings.policy?.mode ?? "trusted";
  const strategy = settings.persistence?.strategy ?? "commit";

  const getPull = async () =>
    (
      await api.call<Pull[]>("GET /repos/{owner}/{repo}/pulls", {
        state: "all",
        head: `${repoParts(repository).owner}:${branch}`,
        base: repo.default_branch,
      })
    )[0];
  if (strategy === "pull-request") {
    const existing = await getPull();
    if (existing) {
      if (trigger.reconcile)
        await notify(
          `ViaIssue already proposed this request in PR #${existing.number}. Check its merge status.`,
        );
      return "proposed";
    }
    // A successful branch commit may have been followed by failed PR creation.
    const saved = await api
      .call<{ content?: string; encoding?: string }>(
        "GET /repos/{owner}/{repo}/contents/{path}",
        { path: marker, ref: branch },
      )
      .catch((error: unknown) => {
        if (status(error) === 404) return undefined;
        throw error;
      });
    if (saved) {
      const prior = JSON.parse(
        Buffer.from(saved.content ?? "", "base64").toString("utf8"),
      ) as Receipt;
      if (prior.issue !== issue_number || prior.base !== head)
        throw new Error("Stale proposal branch. Submit a fresh issue.");
    }
  }

  let source;
  let result;
  try {
    const request = await resolveInput(root, settings, body);
    source = await collection(root, settings, request.collection);
    await context.verifyTracked?.([
      source.file,
      settings.collections[request.collection].schema,
    ]);
    result = await plan(source.data, source.schema, request);
  } catch (error) {
    const reason =
      error instanceof Error && error.message.startsWith("Conflict:")
        ? "The data revision is stale. Generate a fresh request and edit the issue."
        : "The request failed validation. Run `viaissue plan issue.md` locally with the issue body to see details.";
    await notify(reason);
    return "invalid";
  }
  if (!result.changed) {
    await notify("ViaIssue found no data changes to apply.");
    return "unchanged";
  }
  const approval = await digest(
    JSON.stringify([
      repository,
      issue_number,
      head,
      body,
      result.patch,
      result.after,
    ]),
  );
  const approvalCommand = `/viaissue approve ${approval}`;
  let approved =
    mode === "open" ||
    (mode === "trusted" && (await permission(api, first.user)));
  if (!approved && trigger.approvalId) {
    const comment = await api.call<Comment>(
      "GET /repos/{owner}/{repo}/issues/comments/{comment_id}",
      { comment_id: trigger.approvalId },
    );
    approved =
      comment.body.trim() === approvalCommand &&
      (await permission(api, comment.user));
  }
  if (!approved && trigger.reconcile) {
    for (let page = 1; page <= 10 && !approved; page++) {
      const comments = await api.call<Comment[]>(
        "GET /repos/{owner}/{repo}/issues/{issue_number}/comments",
        {
          ...issueParams,
          page,
          per_page: 100,
        },
      );
      for (const comment of comments) {
        if (
          comment.body.trim() === approvalCommand &&
          (await permission(api, comment.user))
        ) {
          approved = true;
          break;
        }
      }
      if (comments.length < 100) break;
    }
  }
  if (!approved) {
    await notify(
      `ViaIssue validated ${result.patch.length} operation(s). A repository writer can review the change locally with \`viaissue plan issue.md\` at \`${head}\` and approve this exact plan with:\n\n\`\`\`text\n${approvalCommand}\n\`\`\``,
    );
    return "awaiting-approval";
  }
  if (mode === "open" && !repo.private)
    console.warn("ViaIssue open policy is enabled on a public repository");
  const latest = await fetchIssue();
  if (
    latest.body !== first.body ||
    latest.state !== "open" ||
    latest.user?.login !== first.user.login
  ) {
    throw new Error("Issue changed during review. Reconcile the latest issue.");
  }
  const contents = jsonText(result.after);
  const receiptData: Receipt = {
    issue: issue_number,
    approval,
    base: head,
    dataHash: await digest(contents),
    file: source.file,
  };
  const files = [
    { path: source.file, contents },
    { path: marker, contents: jsonText(receiptData) },
  ];
  if (strategy === "commit") {
    const url = await commit(
      context,
      repo.default_branch,
      head,
      files,
      issue_number,
    );
    await notify(`ViaIssue applied this request. Commit: ${url}`);
    await close();
    return "applied";
  }

  const branchRef = await api
    .call<{ object: { sha: string } }>(
      "GET /repos/{owner}/{repo}/git/ref/{ref}",
      { ref: `heads/${branch}` },
    )
    .catch((error: unknown) => {
      if (status(error) === 404) return undefined;
      throw error;
    });
  if (!branchRef)
    await api.call("POST /repos/{owner}/{repo}/git/refs", {
      ref: `refs/heads/${branch}`,
      sha: head,
    });
  if (!branchRef || branchRef.object.sha === head)
    await commit(context, branch, head, files, issue_number);
  else {
    const existing = await api.call<{ content: string }>(
      "GET /repos/{owner}/{repo}/contents/{path}",
      {
        path: marker,
        ref: branchRef.object.sha,
      },
    );
    if (
      Buffer.from(existing.content, "base64").toString("utf8") !==
      jsonText(receiptData)
    ) {
      throw new Error(
        "Proposal branch contains a different plan. Submit a fresh issue.",
      );
    }
  }
  const pr = await api
    .call<Pull>("POST /repos/{owner}/{repo}/pulls", {
      title: `ViaIssue: apply issue #${issue_number}`,
      head: branch,
      base: repo.default_branch,
      body: `ViaIssue request #${issue_number}. Review and merge using repository branch rules.`,
    })
    .catch((error: unknown) => {
      if (status(error) === 403 || status(error) === 422) {
        throw new Error(
          "PR creation rejected. Check Actions PR permissions, branch rules and whether a proposal already exists, then reconcile.",
        );
      }
      throw error;
    });
  await notify(
    `ViaIssue proposed this request in PR #${pr.number}. The issue remains open until the change reaches the default branch.`,
  );
  return "proposed";
}

interface Event {
  action?: string;
  issue?: { number?: number; pull_request?: unknown };
  comment?: { id: number; body: string };
  inputs?: { issue?: string | number };
  pull_request?: {
    merged?: boolean;
    base: { sha: string; ref: string };
    head: { ref: string; repo?: { full_name: string } };
  };
  repository?: { default_branch: string };
}

async function githubEvent(): Promise<Event> {
  const file = process.env.GITHUB_EVENT_PATH;
  if (!file) throw new Error("GITHUB_EVENT_PATH is required");
  return JSON.parse(await readFile(file, "utf8")) as Event;
}

export async function verifyMerge(root: string) {
  const event = await githubEvent();
  const pr = event.pull_request;
  const number = pr?.head.ref.match(/^viaissue\/issue-(\d+)$/)?.[1];
  if (
    !pr ||
    !number ||
    !sha.test(pr.base.sha) ||
    pr.head.repo?.full_name !== process.env.GITHUB_REPOSITORY
  ) {
    throw new Error("Expected a ViaIssue proposal from the same repository");
  }
  const receipt = JSON.parse(
    await read(root, receiptFile(issueNumber(number))),
  ) as Receipt;
  if (receipt.base !== pr.base.sha || receipt.issue !== issueNumber(number)) {
    throw new Error(
      "Proposal is stale. Create a new ViaIssue request against the current default branch.",
    );
  }
  if (pr.base.ref !== event.repository?.default_branch)
    throw new Error("Proposal must target the default branch");
  const settings = await config(root);
  const entry = Object.entries(settings.collections).find(
    ([, item]) => item.file === receipt.file,
  );
  const changed = git(
    root,
    "diff",
    "--name-only",
    "-z",
    pr.base.sha,
    "HEAD",
  ).split("\0");
  const expected = [receipt.file, receiptFile(receipt.issue)].sort();
  if (
    JSON.stringify(changed.filter(Boolean).sort()) !== JSON.stringify(expected)
  ) {
    throw new Error(
      "Proposal must change exactly its registered data file and receipt",
    );
  }
  if (
    !entry ||
    (await digest(await read(root, receipt.file))) !== receipt.dataHash
  ) {
    throw new Error("Proposal data does not match its receipt");
  }
  const source = await collection(root, settings, entry[0]);
  schemaValidator(source.schema)(source.data);
}

export async function githubRun(root: string, explicitIssue?: number) {
  const event = explicitIssue ? undefined : await githubEvent();
  const eventName = explicitIssue
    ? "workflow_dispatch"
    : process.env.GITHUB_EVENT_NAME;
  let trigger: Trigger;
  if (eventName === "workflow_dispatch") {
    trigger = {
      issue: issueNumber(explicitIssue ?? event?.inputs?.issue),
      reconcile: true,
    };
  } else if (
    eventName === "issues" &&
    ["opened", "edited", "reopened"].includes(event?.action ?? "")
  ) {
    trigger = { issue: issueNumber(event?.issue?.number) };
  } else if (
    eventName === "issue_comment" &&
    event?.action === "created" &&
    !event.issue?.pull_request &&
    approvalPattern.test(event.comment?.body.trim() ?? "")
  ) {
    trigger = {
      issue: issueNumber(event.issue?.number),
      approvalId: issueNumber(event.comment?.id),
    };
  } else if (
    eventName === "pull_request_target" &&
    event?.action === "closed" &&
    event.pull_request?.merged &&
    event.pull_request.head.repo?.full_name === process.env.GITHUB_REPOSITORY &&
    event.pull_request.base.ref === event.repository?.default_branch
  ) {
    const match = event.pull_request.head.ref.match(/^viaissue\/issue-(\d+)$/);
    if (!match) return "ignored";
    trigger = { issue: issueNumber(match[1]) };
    try {
      await read(root, receiptFile(trigger.issue));
    } catch (error) {
      if (
        status(error) === 404 ||
        (error as NodeJS.ErrnoException).code === "ENOENT"
      )
        return "ignored";
      throw error;
    }
  } else return "ignored";
  try {
    return await runIssue(githubContext(root), trigger);
  } catch (error) {
    if (typeof status(error) === "number") {
      throw new Error(
        `GitHub API request failed (HTTP ${status(error)}). Check token permissions and branch rules, then reconcile the issue.`,
      );
    }
    throw error;
  }
}
