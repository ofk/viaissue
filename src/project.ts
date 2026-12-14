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
import type { Json, Request } from "./core.js";

export interface FormConfig {
  collection: string;
  target: string;
  id?: string;
  operations: ("add" | "update" | "delete")[];
  fields: string[];
  widgets?: Record<string, "input" | "textarea" | "json">;
}
export interface Config {
  version: 1;
  collections: Record<string, { file: string; schema: string }>;
  policy?: { mode: "trusted" | "open" | "manual" };
  persistence?: { strategy: "commit" | "pull-request" };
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
      persistence: object({ strategy: { enum: ["commit", "pull-request"] } }, [
        "strategy",
      ]),
      forms: mapping(
        object(
          {
            collection: string,
            target: { type: "string" },
            id: string,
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
        !/^(?:[a-zA-Z0-9_][a-zA-Z0-9._-]*|\.github)$/.test(part) ||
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

export async function config(root: string): Promise<Config> {
  return validateConfig(
    parse(await read(root, "viaissue.yml", 256_000), { maxAliasCount: 0 }),
  );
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
): Promise<void> {
  const path = await safePath(root, relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(await safePath(root, relative), content, { flag: "wx" });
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

export async function apply(
  root: string,
  resolve: (settings: Config) => Promise<Request>,
) {
  return withLock(root, async () => {
    const settings = await config(root);
    const request = await resolve(settings);
    const source = await collection(root, settings, request.collection);
    const result = await plan(source.data, source.schema, request);
    if (result.changed)
      await replace(root, source.file, jsonText(result.after), source.dataText);
    return result;
  });
}

export async function scaffoldConfig(root: string): Promise<void> {
  await create(
    root,
    "viaissue.yml",
    stringify({
      version: 1,
      collections: {},
      policy: { mode: "trusted" },
      persistence: { strategy: "commit" },
    }),
  );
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
