import AjvModule from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";
import formats from "ajv-formats";
import patch from "fast-json-patch";
import type { Operation } from "fast-json-patch";
import { fromMarkdown } from "mdast-util-from-markdown";

export type Json =
  null | boolean | number | string | Json[] | { [key: string]: Json };
export interface Request {
  version: 1;
  collection: string;
  revision: string;
  patch: Operation[];
}
export interface BatchRequest {
  version: 1;
  changes: Request[];
}
export type ChangeRequest = Request | BatchRequest;
export interface Plan extends Request {
  before: Json;
  after: Json;
  changed: boolean;
}

const { Ajv } = AjvModule;
const ajv = new Ajv({ strict: true, ownProperties: true, allErrors: false });
const requestSchema = {
  type: "object",
  required: ["version", "collection", "revision", "patch"],
  additionalProperties: false,
  properties: {
    version: { const: 1 },
    collection: { type: "string", pattern: "^[a-z][a-z0-9-]{0,39}$" },
    revision: { type: "string", pattern: "^[0-9a-f]{64}$" },
    patch: {
      type: "array",
      maxItems: 1000,
      items: {
        oneOf: [
          ...[["add", "replace", "test"], ["move", "copy"], ["remove"]].map(
            (ops, index) => {
              const extra =
                index === 0
                  ? { value: {} }
                  : index === 1
                    ? { from: { type: "string", maxLength: 1024 } }
                    : {};
              return {
                type: "object",
                additionalProperties: false,
                required: ["op", "path", ...Object.keys(extra)],
                properties: {
                  op: { enum: ops },
                  path: { type: "string", maxLength: 1024 },
                  ...extra,
                },
              };
            },
          ),
        ],
      },
    },
  },
};
const checkRequest = ajv.compile<Request>(requestSchema);
const forbidden = new Set([
  ...Object.getOwnPropertyNames(Object.prototype),
  "prototype",
]);

export function jsonText(value: unknown): string {
  return JSON.stringify(value, null, 2) + "\n";
}

export function assertJson(value: unknown, depth = 0): asserts value is Json {
  if (depth > 128) throw new Error("JSON nesting exceeds 128 levels");
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return;
  if (
    typeof value !== "object" ||
    (!Array.isArray(value) &&
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new Error("Expected a JSON value");
  }
  const entries = Object.entries(value);
  if (
    Array.isArray(value) &&
    (entries.length !== value.length ||
      entries.some(([key], index) => key !== String(index)))
  ) {
    throw new Error("Expected a dense JSON array");
  }
  for (const [key, child] of entries) {
    if (forbidden.has(key)) throw new Error("Unsupported JSON property name");
    assertJson(child, depth + 1);
  }
}

export async function digest(text: string): Promise<string> {
  const bytes = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(bytes), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export function revision(data: Json): Promise<string> {
  return digest(JSON.stringify(data));
}

export function schemaValidator(schema: Json) {
  // Each schema gets its own registry so separate collections can use the same $id.
  const dialect =
    schema && typeof schema === "object" && !Array.isArray(schema)
      ? schema.$schema
      : undefined;
  const Compiler =
    dialect === "https://json-schema.org/draft/2020-12/schema"
      ? Ajv2020.Ajv2020
      : dialect === "https://json-schema.org/draft/2019-09/schema"
        ? Ajv2019.Ajv2019
        : Ajv;
  const compiler = new Compiler({
    strict: true,
    strictRequired: false,
    allowUnionTypes: true,
    ownProperties: true,
  });
  formats.default(compiler);
  const validate = compiler.compile(
    schema as Parameters<typeof ajv.compile>[0],
  );
  return (data: Json) => {
    if (!validate(data)) {
      const error = validate.errors?.[0];
      throw new Error(
        `Data Schema violation at ${JSON.stringify(error?.instancePath || "/")} (${error?.keyword})`,
      );
    }
  };
}

export function pointerParts(path: string): string[] {
  if (path === "") return [];
  if (!path.startsWith("/") || /~(?![01])/.test(path))
    throw new Error("Invalid JSON Pointer");
  const parts = path
    .slice(1)
    .split("/")
    .map((key) => key.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (parts.some((key) => forbidden.has(key)))
    throw new Error("Unsafe JSON Pointer");
  return parts;
}

export const pointer = (parts: string[]) =>
  parts
    .map((key) => "/" + key.replaceAll("~", "~0").replaceAll("/", "~1"))
    .join("");

export function normalizeRequest(input: unknown): Request {
  assertJson(input);
  if (!checkRequest(input)) {
    const error = checkRequest.errors?.[0];
    throw new Error(
      `Invalid request at ${error?.instancePath || "/"} (${error?.keyword})`,
    );
  }
  for (const op of input.patch) {
    pointerParts(op.path);
    if ("from" in op) {
      pointerParts(op.from);
      if (op.op === "move" && op.path.startsWith(op.from + "/")) {
        throw new Error("Cannot move a value into its own child");
      }
    }
  }
  return input;
}

function requestJson(text: string): unknown {
  if (new TextEncoder().encode(text).length > 1_000_000)
    throw new Error("Request exceeds 1 MB");
  const source = text.trim();
  if (source.startsWith("{")) return JSON.parse(source);
  const blocks = fromMarkdown(source).children.filter(
    (node) => node.type === "code" && node.lang === "json",
  );
  if (blocks.length !== 1 || blocks[0].type !== "code")
    throw new Error("Expected one fenced JSON request");
  return JSON.parse(blocks[0].value);
}

export function parseRequest(text: string): Request {
  return normalizeRequest(requestJson(text));
}

export function normalizeChange(input: unknown): ChangeRequest {
  assertJson(input);
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    !Object.hasOwn(input, "changes")
  ) {
    return normalizeRequest(input);
  }
  const { version, changes } = input;
  if (
    version !== 1 ||
    Object.keys(input).length !== 2 ||
    !Array.isArray(changes) ||
    changes.length < 1 ||
    changes.length > 8
  ) {
    throw new Error(
      "Expected a version 1 batch containing one to eight requests",
    );
  }
  const requests = changes.map(normalizeRequest);
  if (
    new Set(requests.map((item) => item.collection)).size !== requests.length
  ) {
    throw new Error("A batch may include each collection only once");
  }
  if (requests.reduce((total, item) => total + item.patch.length, 0) > 1000) {
    throw new Error("A batch may include up to 1000 patch operations");
  }
  return { version: 1, changes: requests };
}

export function parseChange(text: string): ChangeRequest {
  return normalizeChange(requestJson(text));
}

export function requestMarkdown(input: unknown): string {
  return `<!-- viaissue:request -->\n\n\`\`\`json\n${jsonText(normalizeChange(input))}\`\`\`\n`;
}

export function requestIssueUrl(repository: string, input: unknown): URL {
  const url = new URL(repository);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    !/^\/[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+\/?$/.test(url.pathname)
  ) {
    throw new Error("Expected an HTTPS GitHub repository URL");
  }
  url.pathname = url.pathname.replace(/\/$/, "") + "/issues/new";
  url.search = "";
  url.hash = "";
  url.searchParams.set("template", "viaissue-json.md");
  url.searchParams.set("body", requestMarkdown(input));
  return url;
}

export async function planBatch(
  sources: Record<string, { data: Json; schema: Json }>,
  input: unknown,
): Promise<{ version: 1; changes: Plan[] }> {
  const request = structuredClone(normalizeChange(input));
  const plans: Plan[] = [];
  for (const item of "changes" in request ? request.changes : [request]) {
    if (!Object.hasOwn(sources, item.collection))
      throw new Error("Unknown collection");
    const source = sources[item.collection];
    plans.push(await plan(source.data, source.schema, item));
  }
  return { version: 1, changes: plans };
}

export async function diff(
  collection: string,
  before: Json,
  after: Json,
): Promise<Request> {
  assertJson(before);
  assertJson(after);
  const containers =
    before !== null &&
    after !== null &&
    typeof before === "object" &&
    typeof after === "object" &&
    Array.isArray(before) === Array.isArray(after);
  const base = revision(before);
  const operations = containers
    ? patch.compare(before, after)
    : Object.is(before, after)
      ? []
      : [{ op: "replace", path: "", value: structuredClone(after) }];
  return normalizeRequest({
    version: 1,
    collection,
    revision: await base,
    patch: operations,
  });
}

export async function plan(
  data: Json,
  schema: Json,
  input: unknown,
): Promise<Plan> {
  const request = structuredClone(normalizeRequest(input));
  assertJson(data);
  const before = structuredClone(data);
  if (request.revision !== (await revision(before)))
    throw new Error("Conflict: data revision changed");
  let after = structuredClone(before);
  for (const [index, operation] of request.patch.entries()) {
    try {
      // RFC 6902 array indices are canonical; some engines accept leading zeroes.
      const verify = (path: string, append: boolean) => {
        const parts = pointerParts(path);
        let value: Json | undefined = after;
        for (const [position, key] of parts.entries()) {
          if (Array.isArray(value)) {
            const last = position === parts.length - 1;
            if (
              !(last && append && key === "-") &&
              !/^(0|[1-9][0-9]{0,9})$/.test(key)
            )
              throw new Error();
          }
          value =
            value !== null &&
            typeof value === "object" &&
            Object.hasOwn(value, key)
              ? (value as Record<string, Json>)[key]
              : undefined;
        }
      };
      verify(operation.path, ["add", "move", "copy"].includes(operation.op));
      if ("from" in operation) verify(operation.from, false);
      after = patch.applyOperation(
        after,
        operation,
        true,
        true,
        true,
      ).newDocument;
      assertJson(after);
      if (JSON.stringify(after).length > 8_000_000)
        throw new Error("Output too large");
    } catch {
      throw new Error(`Patch operation ${index + 1} failed (${operation.op})`);
    }
  }
  assertJson(after);
  if (new TextEncoder().encode(jsonText(after)).length > 8_000_000)
    throw new Error("Output data exceeds 8 MB");
  schemaValidator(schema)(after);
  return {
    ...request,
    before,
    after,
    changed: JSON.stringify(before) !== JSON.stringify(after),
  };
}
