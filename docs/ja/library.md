# JavaScript・TypeScript ライブラリ

[English](../library.md) · 日本語

別のアプリケーションから変更リクエストを作成・検証できます。計画の作成はファイルを更新せず、変更後のデータとパッチを返します。

```ts
import { diff, plan } from "viaissue";

const request = await diff("books", currentBooks, updatedBooks);
const { after, patch } = await plan(currentBooks, booksSchema, request);
```

- `revision` で現在の JSON 値のリビジョンを計算します。
- `parseChange` で JSON や Issue の Markdown を読み取り、`planBatch` で複数 Collection にまたがる変更を計画します。
- 短いリクエストは `requestIssueUrl` で Issue の入力欄に事前入力できます。コピーして貼り付ける場合は `requestMarkdown` を使います。
- 生成した Issue Forms の回答を扱うには、`viaissue/forms` の `defineForm`、`answers`、非同期の `formRequest` を使います。

コアとフォームのモジュールは Web Crypto を利用し、ファイルシステムに依存しません。ブラウザーで使う場合は、バンドラーと、Ajv が生成したバリデーターの実行を許可するビルド設定が必要です。[リクエスト形式とフォーム設定](configuration.md)も参照してください。
