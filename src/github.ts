import { request as octokit } from "@octokit/request";
import { execFileSync } from "node:child_process";
import { digest, jsonText } from "./core.js";
import { checkPersistence, status } from "./github-rules.js";
import type { Repository } from "./github-rules.js";
import { isIssueRequest, resolveInput } from "./input.js";
import { config, planProject, read } from "./project.js";

type ApiParameters = Record<string, unknown>;
type User = { login: string; type: string };
export type Issue = {
  body: string | null;
  state: string;
  user: User | null;
  pull_request?: unknown;
};
type Comment = { body: string; user: User | null };
type Pull = {
  number: number;
  node_id: string;
  auto_merge?: { merge_method: string } | null;
  state: string;
  head: { sha: string };
};
type PersistedFile = { file: string; dataHash: string };
export type Receipt = {
  issue: number;
  approval: string;
  base: string;
} & (PersistedFile | { files: PersistedFile[] });

export interface GitHubApi {
  call<T>(route: string, params?: ApiParameters): Promise<T>;
}

export interface Context {
  root: string;
  repository: string;
  head: string;
  api: GitHubApi;
  verifyTracked?: (paths: string[]) => Promise<void>;
}

export type Trigger = {
  issue: number;
  approvalId?: number;
  reconcile?: boolean;
  quiet?: boolean;
  receiptOnly?: boolean;
};
const writers = new Set(["admin", "maintain", "write"]);
export const approvalPattern = /^\/viaissue approve ([a-f0-9]{64})$/;
export const issueNumber = (value: unknown): number => {
  const number =
    typeof value === "string" && /^[1-9]\d*$/.test(value)
      ? Number(value)
      : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1)
    throw new Error("Expected a positive issue number");
  return number;
};
export const receiptFile = (issue: number) =>
  `.github/viaissue/receipts/${issue}.json`;

function repoParts(repository: string) {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    throw new Error("Invalid GITHUB_REPOSITORY");
  const [owner, repo] = repository.split("/");
  return { owner, repo };
}

export function git(root: string, ...args: string[]) {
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
  const endpoint = (
    process.env.GITHUB_API_URL ?? "https://api.github.com"
  ).replace(/\/$/, "");
  const graphqlUrl =
    process.env.GITHUB_GRAPHQL_URL ??
    endpoint.replace(/\/v3$/, "") + "/graphql";
  for (const value of [endpoint, graphqlUrl]) {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password) {
      throw new Error(
        "GitHub API URLs must use HTTPS without embedded credentials",
      );
    }
  }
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
        const graphql = route === "POST /graphql";
        const result = await client(
          graphql ? `POST ${graphqlUrl}` : route,
          graphql ? params : { ...parts, ...params },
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

export async function latestGitHub(api: GitHubApi) {
  const repo = await api.call<Repository>("GET /repos/{owner}/{repo}");
  const current = await api.call<{ object: { sha: string } }>(
    "GET /repos/{owner}/{repo}/git/ref/{ref}",
    {
      ref: `heads/${repo.default_branch}`,
    },
  );
  return { repo, sha: current.object.sha };
}

export async function setupGitHub({
  api,
  head,
}: Pick<Context, "api" | "head">) {
  const { repo, sha } = await latestGitHub(api);
  if (head !== sha)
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
    await context.verifyTracked?.([marker]);
    if (first.state === "open") {
      await notify(
        "ViaIssue applied this request. Its receipt is present on the default branch.",
      );
      await close();
    }
    return "applied";
  }
  if (
    trigger.receiptOnly ||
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
  const method = settings.persistence?.autoMerge;
  await checkPersistence(api, repo, strategy, method);

  const getPull = async () =>
    (
      await api.call<Pull[]>("GET /repos/{owner}/{repo}/pulls", {
        state: "all",
        head: `${repoParts(repository).owner}:${branch}`,
        base: repo.default_branch,
      })
    )[0];
  const proposal = strategy === "pull-request" ? await getPull() : undefined;
  if (proposal && (!method || proposal.state !== "open")) {
    if (trigger.reconcile && !trigger.quiet) {
      await notify(
        `ViaIssue already proposed this request in PR #${proposal.number}.`,
      );
    }
    return "proposed";
  }

  let plans;
  try {
    const request = await resolveInput(root, settings, body);
    plans = await planProject(root, settings, request);
    await context.verifyTracked?.(
      plans.flatMap(({ source }) => [source.file, source.schemaPath]),
    );
  } catch (error) {
    const reason =
      error instanceof Error && error.message.startsWith("Conflict:")
        ? "The data revision is stale. Generate a fresh request and edit the issue."
        : "The request failed validation. Run `viaissue plan issue.md` locally with the issue body to see details.";
    if (!trigger.quiet) await notify(reason);
    return "invalid";
  }
  const updates = plans.filter(({ result }) => result.changed);
  if (!updates.length) {
    if (!trigger.quiet)
      await notify("ViaIssue found no data changes to apply.");
    return "unchanged";
  }
  const operations = plans.flatMap(({ result }) => result.patch);
  const proposed =
    plans.length === 1
      ? plans[0].result.after
      : plans.map(({ result }) => result.after);
  const approval = await digest(
    JSON.stringify([
      repository,
      issue_number,
      head,
      body,
      operations,
      proposed,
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
    for (let page = 1; !approved; page++) {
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
    if (!trigger.quiet)
      await notify(
        `ViaIssue validated ${operations.length} operation(s) across ${plans.length} collection(s). A repository writer can review the change locally with \`viaissue plan issue.md\` at \`${head}\` and approve this exact plan with:\n\n\`\`\`text\n${approvalCommand}\n\`\`\``,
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
  const dataFiles = updates.map(({ source, result }) => ({
    path: source.file,
    contents: jsonText(result.after),
  }));
  if (
    dataFiles.reduce(
      (total, file) => total + Buffer.byteLength(file.contents),
      0,
    ) > 8_000_000
  ) {
    throw new Error("GitHub transaction data exceeds 8 MB");
  }
  const digests = await Promise.all(
    dataFiles.map(async (file) => ({
      file: file.path,
      dataHash: await digest(file.contents),
    })),
  );
  const receiptData: Receipt = {
    issue: issue_number,
    approval,
    base: head,
    ...(digests.length === 1 ? digests[0] : { files: digests }),
  };
  const files = [
    ...dataFiles,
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

  const finish = async (pr: Pull, method: "merge" | "squash" | "rebase") => {
    const result = await finishProposal(context, pr, files, method, notify);
    if (result !== "merged") return result;
    const latest = await latestGitHub(api);
    if ((await remoteFile(api, marker, latest.sha)) !== jsonText(receiptData)) {
      throw new Error(
        "GitHub reported a merge but the receipt could not be confirmed. Reconcile the issue.",
      );
    }
    await notify(`ViaIssue applied this request through PR #${pr.number}.`);
    await close();
    return "applied";
  };
  if (proposal && method) return finish(proposal, method);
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
  if (method) return finish(pr, method);
  await notify(
    `ViaIssue proposed this request in PR #${pr.number}. The issue remains open until the change reaches the default branch.`,
  );
  return "proposed";
}

async function remoteFile(api: GitHubApi, path: string, ref: string) {
  type Blob = { content?: string; encoding?: string };
  let response = await api.call<Blob & { sha?: string; type?: string }>(
    "GET /repos/{owner}/{repo}/contents/{path}",
    { path, ref },
  );
  if (response.type && response.type !== "file")
    throw new Error("Expected a regular GitHub file");
  if (response.encoding === "none" && response.sha) {
    response = await api.call<Blob>(
      "GET /repos/{owner}/{repo}/git/blobs/{file_sha}",
      { file_sha: response.sha },
    );
  }
  if (response.encoding !== "base64" || response.content === undefined)
    throw new Error("Could not read committed GitHub file");
  return Buffer.from(response.content, "base64").toString("utf8");
}

async function finishProposal(
  { api, head }: Context,
  pr: Pull,
  expected: { path: string; contents: string }[],
  method: "merge" | "squash" | "rebase",
  notify: (text: string) => Promise<unknown>,
) {
  const candidate = await api.call<{
    parents: { sha: string }[];
    files?: { filename: string; status: string }[];
  }>("GET /repos/{owner}/{repo}/commits/{ref}", { ref: pr.head.sha });
  if (
    candidate.parents.length !== 1 ||
    candidate.parents[0].sha !== head ||
    candidate.files?.length !== expected.length ||
    expected.some(
      (file) =>
        !candidate.files?.some(
          (item) =>
            item.filename === file.path &&
            item.status ===
              (file.path.startsWith(".github/") ? "added" : "modified"),
        ),
    )
  ) {
    throw new Error(
      "The PR no longer matches the reviewed proposal. Submit a fresh issue.",
    );
  }
  for (const file of expected) {
    const contents = await remoteFile(api, file.path, pr.head.sha);
    if (contents !== file.contents)
      throw new Error("The PR contents differ from the reviewed proposal.");
  }
  if (pr.auto_merge) {
    if (pr.auto_merge.merge_method.toLowerCase() !== method) {
      throw new Error(
        "Existing GitHub auto-merge method differs from ViaIssue configuration.",
      );
    }
    return "proposed";
  }
  type Reply = {
    data?: { enablePullRequestAutoMerge?: { pullRequest?: { id: string } } };
    errors?: unknown[];
  };
  const reply = await api.call<Reply>("POST /graphql", {
    query: `mutation ($input: EnablePullRequestAutoMergeInput!) {
      enablePullRequestAutoMerge(input: $input) { pullRequest { id } }
    }`,
    variables: {
      input: {
        pullRequestId: pr.node_id,
        expectedHeadOid: pr.head.sha,
        mergeMethod: method.toUpperCase(),
      },
    },
  });
  if (
    !reply.errors?.length &&
    reply.data?.enablePullRequestAutoMerge?.pullRequest?.id
  ) {
    await notify(
      `ViaIssue proposed PR #${pr.number} and enabled GitHub auto-merge. The issue stays open until the receipt reaches the default branch.`,
    );
    return "proposed";
  }
  // GitHub can reject enabling auto-merge on a PR already ready to merge.
  // Ask GitHub to merge with the same immutable head and enforced branch rules.
  type MergeState = {
    data?: {
      node?: {
        mergeStateStatus: string;
        headRefOid: string;
        baseRefOid: string;
        autoMergeRequest?: unknown;
      };
    };
  };
  const state = await api.call<MergeState>("POST /graphql", {
    query: `query ($id: ID!) {
      node(id: $id) {
        ... on PullRequest { mergeStateStatus headRefOid baseRefOid autoMergeRequest { enabledAt } }
      }
    }`,
    variables: { id: pr.node_id },
  });
  const candidateState = state.data?.node;
  if (
    candidateState?.headRefOid !== pr.head.sha ||
    candidateState.baseRefOid !== head
  ) {
    throw new Error(
      "The PR base or head changed before auto-merge. Reconcile the issue.",
    );
  }
  if (candidateState.autoMergeRequest) return "proposed";
  if (candidateState.mergeStateStatus !== "CLEAN") {
    throw new Error(
      "GitHub could not enable auto-merge. Check PR requirements and token access, then reconcile.",
    );
  }
  const current = await setupGitHub({ api, head });
  await checkPersistence(api, current, "pull-request", method);
  const merged = await api
    .call<{ merged: boolean }>(
      "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
      {
        pull_number: pr.number,
        sha: pr.head.sha,
        merge_method: method,
      },
    )
    .catch((error: unknown) => {
      if ([403, 405, 409, 422].includes(status(error) ?? 0))
        return { merged: false };
      throw error;
    });
  if (!merged.merged)
    throw new Error(
      "GitHub could not enable auto-merge or merge the proposal. Check PR requirements and token access, then reconcile.",
    );
  return "merged";
}
