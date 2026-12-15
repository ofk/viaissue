# JavaScript and TypeScript library

English · [日本語](ja/library.md)

Use the library to prepare and validate change requests from another application. Request planning returns the proposed state and patch without writing files.

```ts
import { diff, plan } from "viaissue";

const request = await diff("books", currentBooks, updatedBooks);
const { after, patch } = await plan(currentBooks, booksSchema, request);
```

- Use `revision` to calculate the revision of the current JSON value.
- Use `parseChange` to read JSON or Issue Markdown and `planBatch` to plan a request against multiple collections.
- Use `requestIssueUrl` to prefill an Issue for a short request. Use `requestMarkdown` for requests you plan to copy and paste.
- Use `defineForm`, `answers`, and the asynchronous `formRequest` from `viaissue/forms` to adapt generated Issue Forms.

The core and form modules use Web Crypto and have no filesystem dependencies. For browser usage, use a bundler and a build configuration that permits Ajv's generated validators. See [request formats and form configuration](configuration.md).
