import { parseRequest } from "./core.js";
import { answers, defineForm, formRequest, requestMarker } from "./forms.js";
import { collection } from "./project.js";
import type { Config } from "./project.js";

export function isIssueRequest(text: string) {
  return text
    .split(/\r?\n/)
    .some(
      (line) =>
        line.trim() === `<!-- ${requestMarker} -->` ||
        /^### Revision viaissue-form-[a-f0-9]{24}\s*$/.test(line),
    );
}

export async function resolveInput(
  root: string,
  settings: Config,
  text: string,
) {
  if (!/^### Revision viaissue-form-/m.test(text)) return parseRequest(text);
  const fields = answers(text);
  for (const [name, form] of Object.entries(settings.forms ?? {})) {
    const { data, schema } = await collection(root, settings, form.collection);
    for (const operation of form.operations) {
      const definition = await defineForm(name, form, schema, operation);
      if (fields.has(definition.revisionLabel))
        return formRequest(definition, fields, data);
    }
  }
  throw new Error(
    "Unknown or outdated Issue Form. Open the current form and submit again.",
  );
}
