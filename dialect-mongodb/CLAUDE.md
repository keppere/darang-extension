# extensions/dialect-mongodb/ — MongoDB dialect pack

Tables without SQL: `rowModel: 'none'`, one query mode (`mongo`), collections listed as tables.

## Query mode

- **User text is never evaluated.** `shared/mongoScript/` parses mongosh syntax into a `MongoCommand` (one kind per method) and
  `worker/mongoCommandRunner.ts` turns each kind into driver calls. A new method is a new kind: its options in
  `COMMAND_OPTIONS`, its verdict in `mongoGuard.ts` (unknown means write), its call in the runner, its entry in
  `mongoCatalog.ts` for completion.
- The worker applies the guard itself (`mongoRunGuard.ts`), to the whole text and before the first statement runs: read-only
  (`MONGO_READ_ONLY`), confirmation (`ECONFIRM`), and what no connection may run (`MONGO_REFUSED`: a verdict's `refusal`). The window's dialog is a courtesy, never the check.
- **Every statement runs in `runStoppable`**, and every driver call takes `run.options()`: a call without them cannot be stopped.
  Only reads get `maxTimeMS` (60 s unless the text sets its own). Writes and index builds run with `NO_TIME_LIMIT`: cut off by a
  clock they would stay half done. What the window gives no Stop for (saving, dropping, renaming) keeps the limit.
- A stopped query rejects with the host's `ECANCEL`, one the server did not confirm with `ESTOPUNCONFIRMED`.
- BSON is read by `bsonReader.ts` and written by `bsonWriter.ts` only. Ask the driver for raw replies (`RAW_READ`) and take them
  through `mongoReplies.ts`; counts and write results must not get those options. The writer makes a `Map` of each document,
  in which the driver finds no fields: where it looks for some itself (`$out`, `$set`, `updateOne`), use `mongoArguments.ts`. `db.command` ignores the connection's read preference unless it is passed.

## Pipeline builder

- One text and its stages (`shared/pipelineBuilder.ts`): a change of the text reads the stages again and keeps the text as it is
  typed, a change of a stage writes the text again. Where writing it would drop something, the stages are locked and say why.
- A preview (`mongo.previewPipeline`) runs for a stage only while its preview is open: 20 documents, 2 MB, 10 seconds, no disk use, and
  at most 10,000 documents into the first stage that reads everything (`planPreview`), which the result names. The worker judges it like
  a read-only connection, on every connection: nobody confirms a preview.
- `$out` and `$merge` run through `mongo.runPipeline` only, which takes no pipeline that just reads, wants `isConfirmed`, and has no time
  limit, only Stop.

- Both answer with the server's error as an outcome instead of throwing it: it can hold values of documents, and the app logs what
  an op throws.
- A run that failed, was stopped or got no answer says what may be left behind (`leftBehind`), never that nothing was written.
- A `$sort` in a preview gets `_id` as its last key while `_id` is still the collection's: each stage has its own preview, and ties would
  show other documents in each.

## Results

- `shared/resultRows.ts` makes one column of each top-level field, `_id` first. A cell is plain JavaScript only where nothing is
  lost; digits beyond 2^53 and decimals are text, other types shell text. A field that a document does not have is
  `undefined` and its column `sparse`, which the grid and the exports tell from `null`.

## Credentials and logs

- `redactMongoQuery` (`core.redactQuery`) must also work on text the parser refuses, since that is logged as well. A command that
  carries a credential goes into its list.
- The server repeats a refused command with its documents: errors go through `runFailure`, which cuts them to the command's name.
- Never log filters, documents, field values, index expressions or URIs; log connection ids, command names and counts.

## Assistant reads

- `shared/mongoAssistant.ts` has the words the model is told, the sample query, the reads it is refused (what a person
  has to confirm, reads that wait, anything but a plain `find()` on `system.users`) and the masking of password hashes in what an
  open tab shows it, at every data policy.

## Tests

- `*.integration.test.ts` need the lab (`e2e/mongo-lab/lab.sh up` in the app repo, `MONGO_LAB_KEYS` set) and use
  `worker/testing/mongoLab.ts`. The login `app` may use the database `lab` only: give collections a prefix of the run and drop
  them. Never drop a database you did not make.
