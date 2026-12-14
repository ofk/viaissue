import type { GitHubApi } from "./github.js";

const check = "viaissue-verify";
interface Rule {
  type: string;
  parameters?: {
    strict_required_status_checks_policy?: boolean;
    required_status_checks?: { context: string }[];
  };
}

export interface Repository {
  default_branch: string;
  private: boolean;
  allow_auto_merge?: boolean;
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
}

export function status(error: unknown) {
  return (error as { status?: number } | null)?.status;
}

async function optionalAccess<T>(request: Promise<T>) {
  return request.catch((error: unknown) => {
    if (status(error) === 403 || status(error) === 404) return undefined;
    throw error;
  });
}

export async function checkPersistence(
  api: GitHubApi,
  repo: Repository,
  strategy: "commit" | "pull-request",
  method?: "merge" | "squash" | "rebase",
) {
  const branch = repo.default_branch;
  if (method) {
    const allowed = {
      merge: repo.allow_merge_commit,
      squash: repo.allow_squash_merge,
      rebase: repo.allow_rebase_merge,
    };
    if (repo.allow_auto_merge !== true || allowed[method] !== true) {
      throw new Error(
        "Enable GitHub auto-merge and the configured merge method in repository settings.",
      );
    }
  }
  const endpoint = "GET /repos/{owner}/{repo}/rules/branches/{branch}";
  const rules: Rule[] = [];
  let readable = false;
  for (let page = 1; ; page++) {
    const items = await optionalAccess(
      api.call<Rule[]>(endpoint, { branch, page, per_page: 100 }),
    );
    if (!items) break;
    readable = true;
    rules.push(...items);
    if (items.length < 100) break;
  }
  if (strategy === "commit") {
    if (
      rules.some(
        (rule) => rule.type === "pull_request" || rule.type === "merge_queue",
      )
    ) {
      throw new Error(
        "The default branch requires pull requests. Configure the pull-request strategy.",
      );
    }
    return;
  }
  if (rules.some((rule) => rule.type === "merge_queue")) {
    throw new Error(
      "ViaIssue PR mode requires a strict status check without a merge queue.",
    );
  }
  if (
    rules.some(
      (rule) =>
        rule.type === "required_status_checks" &&
        rule.parameters?.strict_required_status_checks_policy === true &&
        rule.parameters.required_status_checks?.some(
          (item) => item.context === check,
        ),
    )
  )
    return;

  type Protection = {
    required_status_checks?: {
      strict: boolean;
      contexts?: string[];
      checks?: { context: string }[];
    };
  };
  const classic = await optionalAccess(
    api.call<Protection>(
      "GET /repos/{owner}/{repo}/branches/{branch}/protection",
      { branch },
    ),
  );
  const required = classic?.required_status_checks;
  if (
    readable &&
    required?.strict &&
    (required.contexts?.includes(check) ||
      required.checks?.some((item) => item.context === check))
  )
    return;
  throw new Error(
    "PR safety could not be verified. Require the viaissue-verify check with branches up to date in an active ruleset, or use a token that can read existing classic protection.",
  );
}
