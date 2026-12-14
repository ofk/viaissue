import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest, jsonText, schemaValidator } from "./core.js";
import {
  approvalPattern,
  git,
  githubContext,
  issueNumber,
  latestGitHub,
  receiptFile,
  runIssue,
} from "./github.js";
import type { Context, Issue, Receipt, Trigger } from "./github.js";
import { status } from "./github-rules.js";
import { isIssueRequest } from "./input.js";
import { collection, config, read } from "./project.js";

const sha = /^[a-f0-9]{40}$/;

export async function reconcileOpen(
  initial: Context,
  refresh: (head: string) => Promise<Context>,
) {
  const { api } = initial;
  const latest = await latestGitHub(api);
  let snapshot =
    latest.sha === initial.head ? initial : await refresh(latest.sha);
  const issues: number[] = [];
  // Collect all pages before making writes that change the open-issue list.
  for (let page = 1; ; page++) {
    const rows = await api.call<(Issue & { number: number })[]>(
      "GET /repos/{owner}/{repo}/issues",
      {
        state: "open",
        sort: "created",
        direction: "asc",
        page,
        per_page: 100,
      },
    );
    for (const issue of rows) {
      if (issue.pull_request) continue;
      if (
        isIssueRequest(issue.body ?? "") ||
        (await read(
          snapshot.root,
          receiptFile(issueNumber(issue.number)),
        ).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined;
          throw error;
        }))
      )
        issues.push(issueNumber(issue.number));
    }
    if (rows.length < 100) break;
  }
  const results: { issue: number; result: string; message?: string }[] = [];
  for (const issue of new Set(issues)) {
    try {
      const { sha } = await latestGitHub(api);
      if (sha !== snapshot.head) snapshot = await refresh(sha);
      const result = await runIssue(snapshot, {
        issue,
        reconcile: true,
        quiet: true,
      });
      results.push({ issue, result });
    } catch (error) {
      results.push({
        issue,
        result: "failed",
        message: githubError(error).message,
      });
    }
  }
  return results;
}

export async function githubReconcileAll(root: string) {
  try {
    const first = githubContext(root);
    const server = new URL(
      process.env.GITHUB_SERVER_URL ?? "https://github.com",
    );
    if (server.protocol !== "https:" || server.username || server.password) {
      throw new Error(
        "GITHUB_SERVER_URL must use HTTPS without embedded credentials",
      );
    }
    const url = new URL(`/${first.repository}.git`, server).href;
    const token = Buffer.from(
      `x-access-token:${process.env.GITHUB_TOKEN}`,
    ).toString("base64");
    const temporary = await realpath(
      await mkdtemp(join(tmpdir(), "viaissue-reconcile-")),
    );
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) => !key.startsWith("GIT_") && key !== "GITHUB_TOKEN",
      ),
    );
    const execute = (...args: string[]) => {
      try {
        execFileSync("git", args, {
          cwd: temporary,
          stdio: "ignore",
          timeout: 120_000,
          env: {
            ...environment,
            GIT_CONFIG_GLOBAL: "/dev/null",
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_TERMINAL_PROMPT: "0",
            GIT_CONFIG_COUNT: "2",
            GIT_CONFIG_KEY_0: `http.${url}.extraHeader`,
            GIT_CONFIG_VALUE_0: `Authorization: Basic ${token}`,
            GIT_CONFIG_KEY_1: "http.followRedirects",
            GIT_CONFIG_VALUE_1: "false",
          },
        });
      } catch {
        throw new Error(
          "Could not refresh the default-branch checkout. Check the Git URL and token access.",
        );
      }
    };
    try {
      execute("init", "--quiet", "--template=");
      return await reconcileOpen(first, async (head) => {
        if (!sha.test(head))
          throw new Error("Invalid default-branch commit ID");
        execute("fetch", "--quiet", "--no-tags", "--depth=1", url, head);
        execute("checkout", "--quiet", "--detach", head);
        return githubContext(temporary);
      });
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  } catch (error) {
    throw githubError(error);
  }
}

function githubError(error: unknown) {
  if (typeof status(error) === "number") {
    return new Error(
      `GitHub API request failed (HTTP ${status(error)}). Check token permissions and branch rules, then reconcile.`,
    );
  }
  return error instanceof Error ? error : new Error("Unexpected GitHub error");
}

interface Event {
  action?: string;
  issue?: { number?: number; pull_request?: unknown };
  comment?: { id: number; body: string };
  inputs?: { issue?: string | number };
  pull_request?: {
    merged?: boolean;
    base: { sha: string; ref: string };
    head: { ref: string; sha?: string; repo?: { full_name: string } };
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
    !sha.test(pr.head.sha ?? "") ||
    pr.head.repo?.full_name !== process.env.GITHUB_REPOSITORY
  ) {
    throw new Error("Expected a ViaIssue proposal from the same repository");
  }
  if (
    git(root, "rev-parse", "HEAD^1") !== pr.base.sha ||
    git(root, "rev-parse", "HEAD^2") !== pr.head.sha
  ) {
    throw new Error(
      "The checked-out candidate differs from the GitHub pull request",
    );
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
  const files = "files" in receipt ? receipt.files : [receipt];
  if (
    !files.length ||
    files.length > 8 ||
    new Set(files.map((file) => file.file)).size !== files.length
  ) {
    throw new Error("Invalid ViaIssue receipt");
  }
  const changed = git(
    root,
    "diff",
    "--name-only",
    "-z",
    pr.base.sha,
    "HEAD",
  ).split("\0");
  const expected = [
    ...files.map((item) => item.file),
    receiptFile(receipt.issue),
  ].sort();
  if (
    JSON.stringify(changed.filter(Boolean).sort()) !== JSON.stringify(expected)
  ) {
    throw new Error(
      "Proposal must change exactly its registered data files and receipt",
    );
  }
  for (const item of files) {
    const entry = Object.entries(settings.collections).find(
      ([, collection]) => collection.file === item.file,
    );
    if (
      !entry ||
      (await digest(await read(root, item.file))) !== item.dataHash
    ) {
      throw new Error("Proposal data does not match its receipt");
    }
    const source = await collection(root, settings, entry[0]);
    schemaValidator(source.schema)(source.data);
  }
}

export async function githubRun(root: string, explicitIssue?: number) {
  const eventName =
    explicitIssue !== undefined
      ? "workflow_dispatch"
      : process.env.GITHUB_EVENT_NAME;
  const event =
    explicitIssue === undefined && eventName !== "schedule"
      ? await githubEvent()
      : undefined;
  let trigger: Trigger;
  if (
    eventName === "schedule" ||
    (eventName === "workflow_dispatch" &&
      explicitIssue === undefined &&
      !event?.inputs?.issue)
  ) {
    const results = await githubReconcileAll(root);
    console.log(jsonText(results));
    if (results.some((item) => item.result === "failed")) {
      throw new Error(
        "Some issues could not be reconciled. See the per-issue results.",
      );
    }
    return "reconciled";
  }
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
  const context = githubContext(root);
  try {
    return await runIssue(context, trigger);
  } catch (error) {
    try {
      const issue_number = trigger.issue;
      const issue = await context.api.call<Issue>(
        "GET /repos/{owner}/{repo}/issues/{issue_number}",
        { issue_number },
      );
      if (
        issue.state === "open" &&
        !issue.pull_request &&
        isIssueRequest(issue.body ?? "")
      ) {
        await context.api.call(
          "POST /repos/{owner}/{repo}/issues/{issue_number}/comments",
          {
            issue_number,
            body: "ViaIssue could not complete processing. Check the ViaIssue workflow log for the failed step and reconcile this issue afterwards.",
          },
        );
      }
    } catch {
      // Preserve the original failure when GitHub notification is unavailable.
    }
    throw githubError(error);
  }
}
