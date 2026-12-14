#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import {
  diff,
  jsonText,
  requestMarkdown,
  revision,
  schemaValidator,
} from "./core.js";
import type { Plan } from "./core.js";
import { generated } from "./generate.js";
import { githubContext, issueNumber, setupGitHub } from "./github.js";
import { githubReconcileAll, githubRun, verifyMerge } from "./github-events.js";
import { checkPersistence } from "./github-rules.js";
import { resolveInput } from "./input.js";
import {
  apply,
  collection,
  config,
  parseJson,
  planProject,
  recoverApply,
  scaffoldConfig,
  scaffoldData,
} from "./project.js";

const cli = new Command()
  .name("viaissue")
  .description("Git-backed data, writable through issues.")
  .version("0.1.0")
  .option(
    "--root <directory>",
    "Project root (defaults to Git root or the current directory)",
  );

async function root() {
  const specified = cli.opts<{ root?: string }>().root;
  if (specified) return realpath(specified);
  try {
    return await realpath(
      execFileSync("git", ["rev-parse", "--show-toplevel"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim(),
    );
  } catch {
    return realpath(process.cwd());
  }
}

async function input(file: string) {
  if (file !== "-") {
    if ((await stat(file)).size > 8_000_000)
      throw new Error("Input exceeds 8 MB");
    return readFile(file, "utf8");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const value of process.stdin) {
    const chunk = Buffer.from(value);
    length += chunk.length;
    if (length > 8_000_000) throw new Error("Input exceeds 8 MB");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function showBatch(
  output: Plan | { version: 1; changes: Plan[] },
  json: boolean,
) {
  if (json) process.stdout.write(jsonText(output));
  else
    for (const item of "changes" in output ? output.changes : [output])
      show(item);
}

function show(result: Plan) {
  console.log(
    `${result.collection}: ${result.changed ? result.patch.length + " operation(s)" : "no changes"}`,
  );
  for (const operation of result.patch) {
    const target = JSON.stringify(operation.path);
    const detail =
      "from" in operation
        ? ` from ${JSON.stringify(operation.from)}`
        : "value" in operation
          ? ` = ${JSON.stringify(operation.value)}`
          : "";
    console.log(`  ${operation.op} ${target}${detail}`);
  }
}

const scaffold = cli
  .command("scaffold")
  .description("Create user-owned project files");
scaffold.command("config").action(async () => scaffoldConfig(await root()));
scaffold
  .command("data <collection>")
  .option("--file <path>", "Register an existing data file")
  .option("--schema <path>", "Register an existing schema")
  .action(async (name, options) => scaffoldData(await root(), name, options));

async function generation(check: boolean, formsOnly = false) {
  const project = await root();
  await generated(
    project,
    await config(project),
    check ? "check" : "write",
    formsOnly,
  );
}

const modes = ["trusted", "open", "manual"];
const strategies = ["commit", "pull-request"];
cli
  .command("init")
  .description("Create configuration and GitHub files")
  .addOption(new Option("--policy <mode>", "Approval policy").choices(modes))
  .addOption(
    new Option("--strategy <strategy>", "Persistence strategy").choices(
      strategies,
    ),
  )
  .option(
    "--interactive",
    "Prompt for missing approval and persistence choices",
  )
  .action(async (options) => {
    const project = await root();
    const existing = await config(project).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (existing) {
      if (options.policy || options.strategy)
        throw new Error(
          "Configuration already exists. Edit viaissue.yml to change these settings.",
        );
      await generated(project, existing, "write");
      return;
    }
    let { policy, strategy } = options;
    if (options.interactive && (!policy || !strategy)) {
      if (!process.stdin.isTTY || !process.stdout.isTTY)
        throw new Error("--interactive requires a terminal");
      const terminal = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      try {
        policy ??=
          (
            await terminal.question(
              "Approval policy [trusted/open/manual] (trusted) ",
            )
          ).trim() || "trusted";
        strategy ??=
          (
            await terminal.question(
              "Persistence [commit/pull-request] (commit) ",
            )
          ).trim() || "commit";
      } finally {
        terminal.close();
      }
    }
    await scaffoldConfig(project, {
      policy: policy ? { mode: policy } : undefined,
      persistence: strategy ? { strategy } : undefined,
    });
    await generation(false);
  });
cli
  .command("generate [target]")
  .description("Regenerate GitHub files or just forms")
  .option("--check", "Check generated output without writing")
  .action(async (target, options) => {
    if (target && !["github", "forms"].includes(target))
      throw new Error("Expected github or forms");
    await generation(Boolean(options.check), target === "forms");
  });

cli
  .command("validate")
  .description("Validate schemas, data and generated files")
  .action(async () => {
    const project = await root();
    const settings = await config(project);
    for (const name of Object.keys(settings.collections)) {
      const source = await collection(project, settings, name);
      schemaValidator(source.schema)(source.data);
    }
    await generated(project, settings, "check");
    console.log("ViaIssue project is valid");
  });

cli
  .command("revision <collection>")
  .description("Print the current data revision")
  .action(async (name) => {
    const project = await root();
    console.log(
      await revision(
        (await collection(project, await config(project), name)).data,
      ),
    );
  });

cli
  .command("diff <collection> <after>")
  .description("Generate a request from the current and desired data")
  .option("--markdown", "Wrap the request for GitHub Issues")
  .option("--before <file>", "Use this JSON snapshot as the base revision")
  .action(async (name, file, options) => {
    const project = await root();
    const source = await collection(project, await config(project), name);
    if (options.before === "-" && file === "-")
      throw new Error("Provide at most one input on stdin");
    const before = options.before
      ? parseJson(await input(options.before))
      : source.data;
    const after = parseJson(await input(file));
    schemaValidator(source.schema)(after);
    const request = await diff(name, before, after);
    process.stdout.write(
      options.markdown ? requestMarkdown(request) : jsonText(request),
    );
  });

cli
  .command("plan <request>")
  .description("Preview a JSON or Issue Markdown request")
  .option("--json", "Print the full machine-readable plan")
  .action(async (file, options) => {
    const project = await root();
    const settings = await config(project);
    const request = await resolveInput(project, settings, await input(file));
    const results = (await planProject(project, settings, request)).map(
      ({ result }) => result,
    );
    showBatch(
      "changes" in request ? { version: 1, changes: results } : results[0],
      Boolean(options.json),
    );
  });

cli
  .command("apply [request]")
  .description("Validate and apply a request to local data")
  .option("--json", "Print the full machine-readable plan")
  .option("--recover", "Roll back an interrupted local multi-file apply")
  .action(async (file, options) => {
    if (Boolean(file) === Boolean(options.recover))
      throw new Error("Provide either a request or --recover");
    const project = await root();
    if (options.recover) {
      await recoverApply(project);
      console.log("ViaIssue rolled back the interrupted apply");
      return;
    }
    const body = await input(file);
    showBatch(
      await apply(project, (settings) => resolveInput(project, settings, body)),
      Boolean(options.json),
    );
  });

const github = cli
  .command("github")
  .description("GitHub Actions and recovery commands");
github
  .command("setup")
  .description("Check the checkout and GitHub API access")
  .action(async () => {
    const project = await root();
    const settings = await config(project);
    await generated(project, settings, "check");
    const context = githubContext(project);
    const meta = await setupGitHub(context);
    await checkPersistence(
      context.api,
      meta,
      settings.persistence?.strategy ?? "commit",
      settings.persistence?.autoMerge,
    );
    console.log(`GitHub default branch: ${meta.default_branch}`);
  });
github
  .command("run")
  .description("Process the current GitHub Actions event")
  .action(async () => {
    console.log(await githubRun(await root()));
  });
github
  .command("reconcile [issue]")
  .description("Retry one issue or recover all open ViaIssue requests")
  .option("--all", "Recover all open requests")
  .action(async (number, options) => {
    if (Boolean(number) === Boolean(options.all))
      throw new Error("Provide either an issue number or --all");
    const project = await root();
    if (!options.all) {
      console.log(await githubRun(project, issueNumber(number)));
      return;
    }
    const results = await githubReconcileAll(project);
    process.stdout.write(jsonText(results));
    if (results.some((item) => item.result === "failed")) process.exitCode = 1;
  });
github
  .command("verify-merge", { hidden: true })
  .action(async () => verifyMerge(await root()));

await cli.parseAsync().catch((error) => {
  console.error(
    `viaissue: ${error instanceof Error ? error.message : "Unexpected error"}`,
  );
  process.exitCode = 1;
});
