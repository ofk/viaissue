# Configuration and requests

English · [日本語](ja/configuration.md)

Put `viaissue.yml` in the Git root. Use project-relative paths to JSON files. Every collection owns a distinct data file, and collections can share a schema. Draft-07, 2019-09, and 2020-12 JSON Schema and standard formats are supported. Bundle schema references within the schema file. Remote schema fetching is disabled.

```yaml
version: 1
collections:
  books:
    file: data/books.json
    schema: schemas/books.schema.json
policy:
  mode: trusted
persistence:
  strategy: commit
```

Data can be an object, array, or scalar. Keep executable configuration and files that grant authority outside the collections. Treat edited content as untrusted in the consuming application, including Markdown or HTML rendered by an SSG.

## Request

A single-collection request uses an RFC 6902 patch with a required `revision`, the SHA-256 of the compact JSON serialization of the current collection. Generate a request with `viaissue diff` or get the hash from `viaissue revision books`. The planner rejects a stale revision before applying operations. A failed operation or failed final Schema validation rejects the entire batch. Source JSON formatting is normalized on a successful write.

```json
{
  "version": 1,
  "collection": "books",
  "revision": "<64-character hex revision>",
  "patch": [{ "op": "move", "from": "/0/chapters/1", "path": "/0/chapters/0" }]
}
```

Patches support `add`, `remove`, `replace`, `move`, `copy`, and `test`. Use an empty JSON Pointer for the root. JavaScript prototype property names are reserved. Use a raw JSON file or one fenced `json` block. GitHub issues using the JSON template retain the template's `<!-- viaissue:request -->` marker.

Use `viaissue diff books after.json --before before.json` when preparing a request from two explicit snapshots. The resulting source revision must still match the live collection when applied.

For multiple collections, send `{"version": 1, "changes": [requestA, requestB]}`, where each item is a complete version 1 request with its own collection and revision. A batch supports up to eight distinct collections and 1,000 patch operations. Every change must pass validation. GitHub writes all changed files and the issue receipt in one commit.

ViaIssue serializes concurrent local writes and replaces each data file by rename. For multiple files it records the original and proposed bytes in `.viaissue-apply.json` while applying. After interruption, check that no ViaIssue process is running, remove the empty `.viaissue-lock` directory if present, and run `viaissue apply --recover` to restore the originals. Recovery stops if a file has other contents. Keep the journal out of version control and keep other local writers stopped during apply or recovery.

## Issue Forms

```yaml
forms:
  section:
    collection: books
    target: "/*/chapters/*/sections"
    id: id
    operations: [add, update, delete]
    fields: [title, body]
    widgets:
      title: input
      body: textarea
```

`target` addresses an array of objects. Each `*` selects an ancestor array item using a stable string ID. Supply parent IDs in order from the root. `id` defaults to `id` and applies to each ancestor and the target record. Use IDs that are unique among siblings. The create form asks the contributor for a new ID by default. Set `idStrategy: uuid` to derive a stable UUIDv8 from the submitted answers and revision. The ID property must accept that value, for example with `type: string` and `format: uuid`. For non-editable fields, create uses writable schema properties with an explicit `default`, such as an empty child array.

List editable fields in display order. ViaIssue uses property titles, descriptions, required fields, string-enum choices and defaults where GitHub supports them. For scalar text fields, use `input` or `textarea` to accept plain text. Use `json` for explicit JSON values. The default update control accepts JSON, including `""` and `null`. Blank answers leave fields unchanged on update and omit editable fields on create. Use a JSON request for property deletion, reordering, movement across parents, or multi-record batches.

The supported form schema path is explicit `properties` and array `items`, including local JSON Pointer references. Use JSON requests for editing units that depend on composed or conditional schemas. All changes still pass full data validation. Schema references and types determine controls, and configuration determines editable fields and operations. `readOnly` prevents editing a field through generated forms. JSON Patch can edit fields that the Data Schema allows.

Copy the collection revision into the Issue Form. If the schema, the form definition or the data revision has changed, resubmit using the current form and revision. The version embedded in the submitted revision heading binds rendering and parsing. Plain text answers trim surrounding whitespace. Avoid unescaped Markdown level-three headings in free text or submit the text as a JSON string.

ViaIssue owns only individually recorded paths in `.github/viaissue/generated.json`. A second generation with unchanged inputs produces identical bytes. Regeneration deletes obsolete managed files only when their contents still match the manifest. When generation reports a manually edited file, preserve a copy if needed and restore its last generated version or remove that specific file before regenerating. If a generation process is interrupted, remove the empty lock directory after confirming the process has exited and run `viaissue generate` to resume with the recorded file hashes. Existing workflows and templates outside the manifest remain untouched.
