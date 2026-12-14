import { fromMarkdown } from "mdast-util-from-markdown";
import {
  assertJson,
  digest,
  normalizeRequest,
  pointer,
  pointerParts,
} from "./core.js";
import type { Json, Request } from "./core.js";
import type { FormConfig } from "./project.js";

type ObjectValue = Record<string, Json>;
type Operation = FormConfig["operations"][number];
type Element = {
  type: string;
  id: string;
  attributes: Record<string, unknown>;
  validations?: { required: boolean };
};
export const requestMarker = "viaissue:request";

function record(value: Json | undefined): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected an object");
  return value;
}

function schemaNode(root: Json, value: Json | undefined): ObjectValue {
  const chain = new Set<string>();
  let node = record(value);
  while (typeof node.$ref === "string") {
    const reference = node.$ref;
    if (!reference.startsWith("#/") || chain.has(reference))
      throw new Error("Unsupported form schema reference");
    chain.add(reference);
    node = record(
      pointerParts(decodeURIComponent(reference.slice(1))).reduce<
        Json | undefined
      >((current, part) => record(current)[part], root),
    );
  }
  return node;
}

function fieldLabel(title: Json | undefined, name: string, index: number) {
  const text = (typeof title === "string" ? title : name)
    .replace(/[^\p{L}\p{N} _-]/gu, " ")
    .trim();
  return `Field ${index + 1} - ${[...(text || name)].slice(0, 40).join("")}`;
}

function element(
  id: string,
  label: string,
  description: string,
  required: boolean,
  type = "input",
): Element {
  return {
    type,
    id,
    attributes: { label, description: description.slice(0, 180) },
    validations: { required },
  };
}

export async function defineForm(
  name: string,
  config: FormConfig,
  schema: Json,
  operation: Operation,
) {
  if (!config.operations.includes(operation))
    throw new Error("Form operation is disabled");
  const parts = pointerParts(config.target);
  const id = config.id ?? "id";
  const generatedId = operation === "add" && config.idStrategy === "uuid";
  pointerParts(pointer([id]));
  let target = schemaNode(schema, schema);
  let parents = 0;
  for (const part of parts) {
    if (target.readOnly === true) throw new Error("Form target is read-only");
    if (part === "*") {
      if (target.type !== "array")
        throw new Error("Form wildcard must address an array");
      parents++;
      target = schemaNode(schema, target.items);
      if (schemaNode(schema, record(target.properties)[id]).type !== "string") {
        throw new Error("Form parent ID must be a string");
      }
    } else {
      target = schemaNode(schema, record(target.properties)[part]);
    }
  }
  if (target.type !== "array") throw new Error("Form target must be an array");
  const item = schemaNode(schema, target.items);
  if (item.readOnly === true || target.readOnly === true)
    throw new Error("Form target is read-only");
  const properties = record(item.properties);
  if (schemaNode(schema, properties[id]).type !== "string")
    throw new Error("Form ID must be a string");
  if (
    operation === "add" &&
    schemaNode(schema, properties[id]).readOnly === true
  ) {
    throw new Error("Form cannot assign a read-only ID");
  }
  const tag = (
    await digest(JSON.stringify([name, config, schema, operation, 1]))
  ).slice(0, 24);
  const revisionLabel = `Revision viaissue-form-${tag}`;
  const parentLabels = Array.from(
    { length: parents },
    (_, index) => `Parent ${index + 1} ID`,
  );
  const fields = config.fields.map((key, index) => {
    pointerParts(pointer([key]));
    if (key === id) throw new Error("Form fields cannot edit the record ID");
    const field = schemaNode(schema, properties[key]);
    if (field.readOnly === true) throw new Error("Form field is read-only");
    const label = fieldLabel(field.title, key, index);
    const required =
      operation === "add" &&
      Array.isArray(item.required) &&
      item.required.includes(key);
    const widget = config.widgets?.[key];
    if (
      (widget === "input" || widget === "textarea") &&
      field.type !== "string"
    ) {
      throw new Error("Text widgets require a string field");
    }
    const options =
      Array.isArray(field.enum) &&
      field.enum.length > 1 &&
      field.enum.every(
        (value) =>
          typeof value === "string" &&
          value.trim() === value &&
          value.length > 0 &&
          value.length <= 80 &&
          !/[\r\n]/.test(value) &&
          value !== "_No response_",
      )
        ? (field.enum as string[])
        : undefined;
    const json =
      widget === "json" ||
      (!widget &&
        (operation === "update" || (!options && field.type !== "string")));
    const description = [
      json
        ? operation === "update"
          ? "Enter JSON. Blank leaves the field unchanged."
          : "Enter a JSON value."
        : "Enter a value.",
      typeof field.minLength === "number"
        ? `Min. length ${field.minLength}.`
        : "",
      typeof field.maxLength === "number"
        ? `Max. length ${field.maxLength}.`
        : "",
      typeof field.minimum === "number" ? `Minimum ${field.minimum}.` : "",
      typeof field.maximum === "number" ? `Maximum ${field.maximum}.` : "",
      typeof field.description === "string" ? field.description : "",
    ]
      .filter(Boolean)
      .join(" ");
    const dropdown = !widget && !json ? options : undefined;
    const control = element(
      `field-${index}`,
      label,
      description,
      required,
      dropdown
        ? "dropdown"
        : json || widget === "textarea"
          ? "textarea"
          : "input",
    );
    if (dropdown) control.attributes.options = dropdown;
    if (operation === "add" && field.default !== undefined) {
      if (dropdown && dropdown.includes(String(field.default)))
        control.attributes.default = dropdown.indexOf(String(field.default));
      else if (!dropdown)
        control.attributes.value = json
          ? JSON.stringify(field.default)
          : String(field.default);
    }
    return { key, label, json, control };
  });
  if (
    Object.keys(config.widgets ?? {}).some(
      (key) => !config.fields.includes(key),
    )
  ) {
    throw new Error("Form widget must refer to an editable field");
  }
  const defaults: ObjectValue = {};
  if (operation === "add") {
    for (const [key, value] of Object.entries(properties)) {
      if (
        key === id ||
        config.fields.includes(key) ||
        typeof value !== "object" ||
        value === null
      )
        continue;
      const property = schemaNode(schema, value);
      if (property.readOnly !== true && property.default !== undefined)
        defaults[key] = property.default;
    }
  }
  if (operation === "add" && Array.isArray(item.required)) {
    for (const key of item.required) {
      if (
        typeof key !== "string" ||
        (key !== id &&
          !config.fields.includes(key) &&
          !Object.hasOwn(defaults, key))
      ) {
        throw new Error("Add form cannot populate all required fields");
      }
    }
  }
  const body = [
    element(
      "revision",
      revisionLabel,
      "Paste the current collection revision from viaissue diff or viaissue revision.",
      true,
    ),
    ...parentLabels.map((label, index) =>
      element(`parent-${index}`, label, "Stable parent record ID.", true),
    ),
    ...(generatedId
      ? []
      : [
          element(
            "record",
            "Record ID",
            operation === "add"
              ? "Choose a new stable ID."
              : "Enter the existing stable ID.",
            true,
          ),
        ]),
    ...(operation === "delete" ? [] : fields.map((field) => field.control)),
  ];
  return {
    tag,
    revisionLabel,
    parentLabels,
    parts,
    fields,
    id,
    operation,
    config,
    body,
    defaults,
    generatedId,
  };
}

export function answers(text: string): Map<string, string> {
  if (new TextEncoder().encode(text).length > 1_000_000)
    throw new Error("Request exceeds 1 MB");
  const headings = fromMarkdown(text).children.filter(
    (node) => node.type === "heading" && node.depth === 3,
  );
  const result = new Map<string, string>();
  for (const [index, node] of headings.entries()) {
    if (node.type !== "heading") continue;
    const heading = text
      .slice(node.position?.start.offset, node.position?.end.offset)
      .replace(/^###\s+/, "")
      .trim();
    if (result.has(heading)) throw new Error("Duplicate Issue Form heading");
    const value = text
      .slice(
        node.position?.end.offset,
        headings[index + 1]?.position?.start.offset,
      )
      .trim();
    result.set(heading, value === "_No response_" ? "" : value);
  }
  return result;
}

export async function formRequest(
  form: Awaited<ReturnType<typeof defineForm>>,
  input: Map<string, string>,
  data: Json,
): Promise<Request> {
  const expected = form.body.map((control) => String(control.attributes.label));
  if (
    input.size !== expected.length ||
    expected.some((label) => !input.has(label))
  ) {
    throw new Error("Invalid or outdated Issue Form");
  }
  const locate = (value: Json | undefined, id: string | undefined) => {
    if (!Array.isArray(value) || !id)
      throw new Error("Missing form target or ID");
    const matches = value.flatMap((item, index) =>
      record(item)[form.id] === id ? [index] : [],
    );
    if (matches.length > 1) throw new Error("Ambiguous form ID");
    return { array: value, index: matches[0] };
  };
  const path: string[] = [];
  let current: Json | undefined = data;
  let parent = 0;
  for (const part of form.parts) {
    if (part === "*") {
      const { array, index } = locate(
        current,
        input.get(form.parentLabels[parent++]),
      );
      if (index === undefined) throw new Error("Parent record was not found");
      current = array[index];
      path.push(String(index));
    } else {
      current = record(current)[part];
      path.push(part);
    }
  }
  let id = input.get("Record ID");
  if (form.generatedId) {
    // UUIDv8 with SHA-256-derived bits. Planning and retrying the same answers
    // against the same revision must keep the ID identical.
    const hash = await digest(
      JSON.stringify([form.tag, expected.map((label) => input.get(label))]),
    );
    const variant = (8 | (Number.parseInt(hash[16], 16) & 3)).toString(16);
    id = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-${variant}${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
  }
  const { array, index } = locate(current, id);
  const operations: Request["patch"] = [];
  if (form.operation === "add") {
    if (index !== undefined) throw new Error("Record ID already exists");
    const item: ObjectValue = { ...form.defaults, [form.id]: id! };
    for (const field of form.fields) {
      const raw = input.get(field.label);
      if (raw) item[field.key] = field.json ? JSON.parse(raw) : raw;
    }
    operations.push({ op: "add", path: pointer([...path, "-"]), value: item });
  } else {
    if (index === undefined) throw new Error("Record was not found");
    const itemPath = [...path, String(index)];
    if (form.operation === "delete")
      operations.push({ op: "remove", path: pointer(itemPath) });
    else
      for (const field of form.fields) {
        const raw = input.get(field.label);
        if (!raw) continue;
        const value: unknown = field.json ? JSON.parse(raw) : raw;
        assertJson(value);
        operations.push({
          op: Object.hasOwn(record(array[index]), field.key)
            ? "replace"
            : "add",
          path: pointer([...itemPath, field.key]),
          value,
        });
      }
  }
  return normalizeRequest({
    version: 1,
    collection: form.config.collection,
    revision: input.get(form.revisionLabel),
    patch: operations,
  });
}
