# 設定とリクエスト

[English](../configuration.md) · 日本語

`viaissue.yml` を Git ルートに置き、プロジェクトルートからの相対パスで JSON ファイルを指定します。各 Collection は別々のデータファイルを持ち、Schema は共有できます。JSON Schema の Draft-07、2019-09、2020-12 と標準のフォーマットに対応しています。参照先は同一の Schema ファイルに含めてください。リモートの Schema は取得しません。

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

データにはオブジェクト、配列、スカラー値を使えます。実行に関わる設定や権限を付与するファイルは Collection の対象外にしてください。編集されたコンテンツは、SSG で表示する Markdown や HTML を含め、利用側のアプリケーションで信頼できない入力として扱ってください。

## リクエスト

単一 Collection のリクエストには、RFC 6902 に基づくパッチと、現在の Collection を空白なしで JSON シリアライズした文字列の SHA-256 ハッシュである `revision` が必要です。`viaissue diff` でリクエストを生成するか、`viaissue revision books` でハッシュを取得します。リビジョンが古いと適用前に拒否されます。操作が一つでも失敗した場合や最終的な Schema 検証に失敗した場合は、バッチ全体を拒否します。書き込みに成功すると JSON の書式は正規化されます。

```json
{
  "version": 1,
  "collection": "books",
  "revision": "<64-character hex revision>",
  "patch": [{ "op": "move", "from": "/0/chapters/1", "path": "/0/chapters/0" }]
}
```

`add`、`remove`、`replace`、`move`、`copy`、`test` を使えます。ルートには空の JSON Pointer を指定します。JavaScript のプロトタイプが持つプロパティ名は予約されています。生の JSON ファイルか、単一の `json` コードブロックを使います。GitHub の JSON 用テンプレートを使う場合は、`<!-- viaissue:request -->` マーカーを残してください。

変更前後の二つのスナップショットから作る場合は、`viaissue diff books after.json --before before.json` を実行します。適用時にも、生成したリビジョンがその時点の Collection と一致している必要があります。

複数 Collection を変更する場合は、`{"version": 1, "changes": [requestA, requestB]}` の形式で、Collection とリビジョンを持つ完全なバージョン 1 リクエストを並べます。1 バッチは異なる Collection 8 件、パッチ操作 1,000 件までです。すべての変更が検証に合格すると、GitHub では変更ファイルと Issue の処理記録が一つのコミットに入ります。

ViaIssue はローカルでの同時書き込みを直列化し、ファイルをリネームして置き換えます。複数ファイルの適用中は変更前後の内容を `.viaissue-apply.json` に記録します。中断した場合は、ViaIssue が動作中でないことを確認し、空の `.viaissue-lock` があれば取り除き、`viaissue apply --recover` を実行して元に戻します。別の内容が書き込まれたファイルがある場合、復旧は停止します。記録ファイルはバージョン管理に含めず、適用中や復旧中は他のプロセスからの書き込みを止めてください。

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

`target` はオブジェクトの配列を指します。各 `*` は、安定した文字列 ID で親の配列要素を選びます。親 ID はルートから順番に入力します。`id` のデフォルトは `id` で、各親要素と対象レコードに適用されます。同じ親の下では ID を一意にしてください。追加フォームではデフォルトで投稿者が ID を入力します。`idStrategy: uuid` を指定すると、回答とリビジョンから再現可能な UUIDv8 を生成します。ID のプロパティは、たとえば `type: string` と `format: uuid` でこの値を受け入れる必要があります。編集欄のないフィールドでも、Schema 上で書き込み可能で、空の子配列などの `default` が指定されていれば、追加時に使用します。

編集できるフィールドは表示順に指定します。ViaIssue は GitHub が対応する範囲で、プロパティのタイトル、説明、必須項目、文字列の列挙値、デフォルト値を利用します。文字列をプレーンテキストで入力するには `input` か `textarea` を、JSON 値を明示して入力するには `json` を使います。更新欄はデフォルトで `""` や `null` を含む JSON を受け付けます。空欄のフィールドは更新時には変更せず、追加時には省略します。プロパティの削除、並べ替え、別の親への移動、複数レコードの一括変更には JSON リクエストを使ってください。

フォームで指定できる Schema のパスは、明示された `properties` と配列の `items` です。ローカルの JSON Pointer 参照も使えます。合成や条件付きの Schema に依存する編集単位には JSON リクエストを使ってください。すべての変更はデータの Schema 全体で検証されます。Schema の参照や型で入力欄が決まり、設定で編集可能なフィールドと操作が決まります。`readOnly` のフィールドは生成したフォームから編集できません。JSON Patch では、データの Schema が許す範囲を変更できます。

Collection のリビジョンを Issue Form にコピーします。Schema、フォーム定義、データのリビジョンが変わった場合は、現在のフォームとリビジョンで投稿し直します。回答のリビジョン見出しに埋め込まれたバージョンによって、生成時の定義と解析時の定義を照合します。プレーンテキストの前後の空白は取り除かれます。自由記述欄で Markdown のレベル3見出しを使う場合はエスケープするか、JSON の文字列として送信してください。

ViaIssue が管理するのは、`.github/viaissue/generated.json` に記録されたパスです。入力が同じなら同じ内容を生成し、不要になった管理ファイルは内容が記録と一致する場合に削除します。手動編集を検出した場合は、必要なら編集内容を別に保存し、対象のファイルを前回生成時の内容に戻すか、そのファイルを取り除いてから再生成します。生成を中断した場合は、プロセスが停止したことを確認し、空のロックディレクトリを取り除いて `viaissue generate` を実行すると、記録済みのハッシュを使って再開できます。管理対象外のワークフローとテンプレートは保持されます。
