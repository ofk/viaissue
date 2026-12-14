#!/usr/bin/env node
import { readFile, realpath, stat } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { Command } from "commander";
import { diff, jsonText, plan, revision, schemaValidator } from "./core.js";
import type { Plan } from "./core.js";
import { generated } from "./generate.js";
import {
  githubContext,
  githubRun,
  setupGitHub,
  verifyMerge,
} from "./github.js";
import { resolveInput } from "./input.js";
import {
  apply,
  collection,
  config,
  parseJson,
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

function show(result: Plan, json: boolean) {
  if (json) process.stdout.write(jsonText(result));
  else {
    console.log(
      `${result.collection}: ${result.changed ? result.patch.length + " operation(s)" : "no changes"}`,
    );
    for (const operation of result.patch)
      console.log(`  ${operation.op} ${JSON.stringify(operation.path || "/")}`);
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

cli
  .command("init")
  .description("Create configuration and GitHub files")
  .action(async () => {
    const project = await root();
    await scaffoldConfig(project).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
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
  .action(async (name, file, options) => {
    const project = await root();
    const source = await collection(project, await config(project), name);
    const after = parseJson(await input(file));
    schemaValidator(source.schema)(after);
    const json = jsonText(await diff(name, source.data, after));
    process.stdout.write(
      options.markdown
        ? `<!-- viaissue:request -->\n\n\`\`\`json\n${json}\`\`\`\n`
        : json,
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
    const source = await collection(project, settings, request.collection);
    show(
      await plan(source.data, source.schema, request),
      Boolean(options.json),
    );
  });

cli
  .command("apply <request>")
  .description("Validate and apply a request to local data")
  .option("--json", "Print the full machine-readable plan")
  .action(async (file, options) => {
    const project = await root();
    const body = await input(file);
    show(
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
    await generated(project, await config(project), "check");
    const meta = await setupGitHub(githubContext(project));
    console.log(`GitHub default branch: ${meta.default_branch}`);
  });
github
  .command("run")
  .description("Process the current GitHub Actions event")
  .action(async () => {
    console.log(await githubRun(await root()));
  });
github
  .command("reconcile <issue>")
  .description("Retry a specific issue against the latest default branch")
  .action(async (number) => {
    console.log(await githubRun(await root(), Number(number)));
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
