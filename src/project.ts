import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { parse, stringify } from "yaml";
import AjvModule from "ajv";
import { assertJson, jsonText, plan, schemaValidator } from "./core.js";
import type { ChangeRequest, Json } from "./core.js";

export interface FormConfig {
  collection: string;
  target: string;
  id?: string;
  idStrategy?: "provided" | "uuid";
  operations: ("add" | "update" | "delete")[];
  fields: string[];
  widgets?: Record<string, "input" | "textarea" | "json">;
}
export interface Config {
  version: 1;
  collections: Record<string, { file: string; schema: string }>;
  policy?: { mode: "trusted" | "open" | "manual" };
  persistence?: {
    strategy: "commit" | "pull-request";
    autoMerge?: "merge" | "squash" | "rebase";
  };
  forms?: Record<string, FormConfig>;
}

const id = "^[a-z][a-z0-9-]{0,39}$";
const string = { type: "string", minLength: 1 };
const object = (properties: object, required: string[] = []) => ({
  type: "object",
  additionalProperties: false,
  properties,
  required,
});
const mapping = (value: object) => ({
  type: "object",
  propertyNames: { pattern: id },
  additionalProperties: value,
});
const check = new AjvModule.Ajv({ ownProperties: true }).compile<Config>(
  object(
    {
      version: { const: 1 },
      collections: mapping(
        object({ file: string, schema: string }, ["file", "schema"]),
      ),
      policy: object({ mode: { enum: ["trusted", "open", "manual"] } }, [
        "mode",
      ]),
      persistence: object(
        {
          strategy: { enum: ["commit", "pull-request"] },
          autoMerge: { enum: ["merge", "squash", "rebase"] },
        },
        ["strategy"],
      ),
      forms: mapping(
        object(
          {
            collection: string,
            target: { type: "string" },
            id: string,
            idStrategy: { enum: ["provided", "uuid"] },
            operations: {
              type: "array",
              items: { enum: ["add", "update", "delete"] },
              minItems: 1,
              uniqueItems: true,
            },
            fields: {
              type: "array",
              items: string,
              uniqueItems: true,
              maxItems: 20,
            },
            widgets: {
              type: "object",
              additionalProperties: { enum: ["input", "textarea", "json"] },
            },
          },
          ["collection", "target", "operations", "fields"],
        ),
      ),
    },
    ["version", "collections"],
  ),
);

export async function safePath(
  root: string,
  relative: string,
): Promise<string> {
  const parts = relative.split("/");
  if (
    parts.some(
      (part) =>
        !/^(?:[a-zA-Z0-9_][a-zA-Z0-9._-]*|\.github|\.viaissue-apply\.json)$/.test(
          part,
        ) ||
        part.endsWith(".") ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    )
  ) {
    throw new Error("Unsafe repository path");
  }
  let path = root;
  for (const [index, part] of parts.entries()) {
    path = join(path, part);
    const stat = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (
      stat &&
      (index === parts.length - 1
        ? !stat.isFile() || stat.nlink !== 1
        : !stat.isDirectory())
    ) {
      throw new Error(`Unsafe file or directory at ${relative}`);
    }
    if (stat && (await realpath(path)) !== path)
      throw new Error(`Path spelling mismatch at ${relative}`);
  }
  return path;
}

export async function read(
  root: string,
  relative: string,
  limit = 8_000_000,
): Promise<string> {
  const path = await safePath(root, relative);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit)
      throw new Error(`Invalid file or size at ${relative}`);
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

export function parseJson(text: string): Json {
  const value: unknown = JSON.parse(text);
  assertJson(value);
  return value;
}

function validateConfig(value: unknown): Config {
  assertJson(value);
  if (!check(value))
    throw new Error(
      `Invalid configuration: ${check.errors?.[0]?.instancePath || "/"}`,
    );
  if (
    value.persistence?.autoMerge &&
    value.persistence.strategy !== "pull-request"
  ) {
    throw new Error("persistence.autoMerge requires the pull-request strategy");
  }
  const entries = Object.values(value.collections);
  const files = new Set<string>();
  const schemas = new Set<string>();
  for (const { file, schema } of entries) {
    for (const path of [file, schema]) {
      if (
        !path.endsWith(".json") ||
        path
          .split("/")
          .some(
            (part) =>
              part.startsWith(".") ||
              part.toLowerCase() === "node_modules" ||
              /^(package(?:-lock)?|npm-shrinkwrap)\.json$/i.test(part),
          )
      ) {
        throw new Error(
          "Collection and schema paths must refer to repository data JSON files",
        );
      }
    }
    if (files.has(file.toLowerCase()))
      throw new Error("Duplicate collection file");
    files.add(file.toLowerCase());
    schemas.add(schema.toLowerCase());
  }
  if ([...files].some((file) => schemas.has(file)))
    throw new Error("Data and schema paths overlap");
  return value;
}

function parseConfig(text: string): Config {
  return validateConfig(parse(text, { maxAliasCount: 0 }));
}

export async function config(root: string): Promise<Config> {
  return parseConfig(await read(root, "viaissue.yml", 256_000));
}

export async function collection(root: string, settings: Config, name: string) {
  if (!Object.hasOwn(settings.collections, name))
    throw new Error("Unknown collection");
  const { file, schema } = settings.collections[name];
  const [dataText, schemaText] = await Promise.all([
    read(root, file),
    read(root, schema, 512_000),
  ]);
  return {
    file,
    schemaPath: schema,
    data: parseJson(dataText),
    schema: parseJson(schemaText),
    dataText,
    schemaText,
  };
}

export async function create(
  root: string,
  relative: string,
  content: string,
  mode = 0o666,
): Promise<void> {
  const path = await safePath(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(await safePath(root, relative), content, {
    flag: "wx",
    mode,
  });
}

export async function replace(
  root: string,
  relative: string,
  content: string,
  expected: string,
): Promise<void> {
  const path = await safePath(root, relative);
  const temp = join(dirname(path), `viaissue-${randomUUID()}.tmp`);
  const mode = (await lstat(path)).mode & 0o777;
  await writeFile(temp, content, { flag: "wx", mode });
  try {
    if ((await read(root, relative)) !== expected)
      throw new Error(`Conflict: ${relative} changed`);
    await rename(temp, await safePath(root, relative));
  } finally {
    await rm(temp, { force: true });
  }
}

export async function withLock<T>(
  root: string,
  run: () => Promise<T>,
): Promise<T> {
  const lock = join(root, ".viaissue-lock");
  await mkdir(lock).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "EEXIST")
      throw new Error("Another ViaIssue operation holds .viaissue-lock");
    throw error;
  });
  try {
    return await run();
  } finally {
    await rmdir(lock);
  }
}

export async function planProject(
  root: string,
  settings: Config,
  request: ChangeRequest,
) {
  const plans = [];
  for (const item of "changes" in request ? request.changes : [request]) {
    const source = await collection(root, settings, item.collection);
    try {
      const result = await plan(source.data, source.schema, item);
      plans.push({ source, result });
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Conflict:")) {
        throw new Error(`Conflict: ${item.collection} data revision changed`);
      }
      throw error;
    }
  }
  return plans;
}

const applyJournal = ".viaissue-apply.json";
type LocalWrite = { path: string; before: string; after: string };

async function rollback(root: string, writes: LocalWrite[]) {
  const current = await Promise.all(
    writes.map((write) => read(root, write.path)),
  );
  if (
    writes.some(
      (write, index) =>
        current[index] !== write.before && current[index] !== write.after,
    )
  ) {
    throw new Error(
      "A file changed outside the transaction. Inspect .viaissue-apply.json before recovering.",
    );
  }
  for (const [index, write] of writes.entries()) {
    if (current[index] !== write.before)
      await replace(root, write.path, write.before, write.after);
  }
  await rm(await safePath(root, applyJournal));
}

export async function recoverApply(root: string) {
  return withLock(root, async () => {
    const raw = parseJson(await read(root, applyJournal, 64_000_000));
    const settings = await config(root);
    const paths = new Set(
      Object.values(settings.collections).map((collection) => collection.file),
    );
    if (
      !Array.isArray(raw) ||
      raw.length < 2 ||
      raw.length > 8 ||
      raw.some(
        (item) =>
          !item ||
          typeof item !== "object" ||
          Array.isArray(item) ||
          typeof item.path !== "string" ||
          !paths.has(item.path) ||
          typeof item.before !== "string" ||
          typeof item.after !== "string",
      ) ||
      new Set(raw.map((item) => (item as LocalWrite).path)).size !== raw.length
    ) {
      throw new Error(
        "Invalid local apply journal or changed collection settings",
      );
    }
    await rollback(root, raw as LocalWrite[]);
  });
}

export async function apply(
  root: string,
  resolve: (settings: Config) => Promise<ChangeRequest>,
) {
  return withLock(root, async () => {
    const pending = await lstat(await safePath(root, applyJournal)).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
      },
    );
    if (pending)
      throw new Error(
        "A local apply was interrupted. Run viaissue apply --recover.",
      );
    const original = await read(root, "viaissue.yml", 256_000);
    const settings = parseConfig(original);
    const request = await resolve(settings);
    const plans = await planProject(root, settings, request);
    const writes = plans
      .filter(({ result }) => result.changed)
      .map(({ source, result }) => ({
        path: source.file,
        before: source.dataText,
        after: jsonText(result.after),
      }));
    if ((await read(root, "viaissue.yml", 256_000)) !== original)
      throw new Error("Conflict: configuration changed");
    for (const { source } of plans) {
      if (
        (await read(root, source.schemaPath, 512_000)) !== source.schemaText ||
        (await read(root, source.file)) !== source.dataText
      )
        throw new Error(`Conflict: ${source.file} or its schema changed`);
    }
    if (writes.length === 1) {
      const [write] = writes;
      await replace(root, write.path, write.after, write.before);
    }
    if (writes.length > 1) {
      const journal = jsonText(writes);
      if (Buffer.byteLength(journal) > 64_000_000)
        throw new Error("Local transaction exceeds 64 MB");
      await create(root, applyJournal, journal, 0o600);
      const completed: LocalWrite[] = [];
      try {
        for (const write of writes) {
          await replace(root, write.path, write.after, write.before);
          completed.push(write);
        }
      } catch (error) {
        try {
          await rollback(root, completed.reverse());
        } catch {
          throw new Error(
            "Apply stopped before rollback completed. Inspect .viaissue-apply.json and run viaissue apply --recover.",
          );
        }
        throw error;
      }
      await rm(await safePath(root, applyJournal));
    }
    const results = plans.map(({ result }) => result);
    return "changes" in request
      ? { version: 1 as const, changes: results }
      : results[0];
  });
}

export async function scaffoldConfig(
  root: string,
  options: Pick<Config, "policy" | "persistence"> = {},
): Promise<void> {
  const settings = validateConfig({
    version: 1,
    collections: {},
    policy: options.policy ?? { mode: "trusted" },
    persistence: options.persistence ?? { strategy: "commit" },
  });
  await create(root, "viaissue.yml", stringify(settings));
}

export async function scaffoldData(
  root: string,
  name: string,
  paths: { file?: string; schema?: string },
) {
  if (!new RegExp(id).test(name)) throw new Error("Invalid collection name");
  if (Boolean(paths.file) !== Boolean(paths.schema))
    throw new Error("Provide both --file and --schema");
  await withLock(root, async () => {
    const previous = await read(root, "viaissue.yml");
    const settings = validateConfig(parse(previous, { maxAliasCount: 0 }));
    if (Object.hasOwn(settings.collections, name))
      throw new Error("Collection already exists");
    const entry = {
      file: paths.file ?? `data/${name}.json`,
      schema: paths.schema ?? `schemas/${name}.schema.json`,
    };
    settings.collections[name] = entry;
    validateConfig(settings);
    const created: string[] = [];
    try {
      if (!paths.file) {
        for (const [path, content] of [
          [entry.file, "[]\n"],
          [
            entry.schema,
            jsonText({ type: "array", items: { type: "object" } }),
          ],
        ]) {
          await create(root, path, content);
          created.push(path);
        }
      }
      const source = await collection(root, settings, name);
      schemaValidator(source.schema)(source.data);
      // Preserve user comments when adding a collection.
      const { parseDocument } = await import("yaml");
      const yaml = parseDocument(previous);
      yaml.setIn(["collections", name], entry);
      await replace(root, "viaissue.yml", yaml.toString(), previous);
    } catch (error) {
      for (const path of created.reverse())
        await rm(await safePath(root, path));
      throw error;
    }
  });
}
