# extensions/http/ — the API Client

A connection kind, `http`: an environment (base URL, variables, secrets), and an engine that sends requests. And a document kind,
`http-collection`: folders and requests, synced as text like any document, edited and sent from
their tabs.

## Layout

- `shared/` holds the rules, with no I/O: the collection format and its repair, variables, URLs, headers, redirects, cookies, secret
  marking, `environmentRules.ts` (what may be saved) and `ipc.ts` (the `http:` channels).
- `main/environmentStore.ts` reads and writes environments as sealed rows of the host's `connections` table.
- `main/requestRunner.ts` fills a request in; `main/exchange.ts` passes it to the engine and the engine's questions to the user
  (`main/conversations.ts`, on both sides of the process); `main/engineClient.ts` runs the engine's process.
- `main/signIn.ts` is OAuth 2.0: `oauthCallback.ts` waits for the browser on this device, `tokens.ts` asks for tokens and renews them,
  `tokenStore.ts` keeps them sealed. The formats are in `shared/oauth.ts`, the other sign-ins in `shared/signIn.ts`.
- Digest, a JWT, AWS Signature v4 and OAuth 1.0 are computed from what is really sent: `shared/signing.ts` fills them in, and
  `main/engine/hopSigner.ts` signs each hop anew with the functions of `main/signing/`. A signature is asked about like the key it was made
  with, never follows a redirect to another origin, and is learned as a secret. Send the URL `sign` returns, not the one it was given.
  NTLM signs in a connection, not a request: `keptConnection.ts` keeps one for its messages, and the body goes only with the last.
  A sign-in can have two credentials (`SIGN_IN_CREDENTIALS`): whatever holds, gates or saves one does it for both.
- `main/http.worker.ts` is that process, `main/engine/` what it does: `engine.ts` (commands), `sendRequest.ts`
  (redirects and questions), `hop.ts` (one request on `node:http`), `replyBody.ts`, `decodeBody.ts`, `bodyStore.ts` and `maskedPart.ts`
  (the body: decoded, kept as a file, read in masked parts). `network.ts` reads an environment's proxy and certificates once per send,
  `proxy.ts` connects through the proxy, `requestBody.ts` streams what is sent.
- `main/engine/bodyPages.ts` cuts a text body into pages, and finds rows and searched text in them, a time-limited step per call;
  `bodyStore.ts` also keeps the views opened on a reply: formatted (`shared/bodyFormat.ts`) or filtered (`shared/jsonPath.ts`) copies.
- `main/requestHistory.ts` keeps the requests sent from this device (`http_history`), `shared/historyTemplate.ts` says what of them.
- `renderer/response/` is the reply: `ResponsePane.tsx` (its states), `ReplyView.tsx` (its parts), `body/` (the text of any size, search,
  filter), `preview/`, `replyTexts.ts` (what it says). `renderer/history/` lists and opens earlier requests, and `renderer/launcher/`
  finds saved ones by name, method and URL.
- `shared/replyTable.ts` finds the lists in a JSON reply and reads one as rows (in the engine's process), `shared/tableValues.ts` says what
  a cell holds, and `shared/insertPlan.ts` which column of a database table gets it. `renderer/response/table/` is the view, the export
  and the insert dialog.
- `shared/index.ts` is the document kind and its sync policy, `shared/collectionEdits.ts` every edit of a collection (pure),
  `shared/collectionTree.ts` the rows of its tree and where a drop goes.
- `renderer/collections/` is the collection in the window: `collections.store.ts` (the open ones, by document id), `collectionSync.ts`
  (loads and follows the stored documents), `collectionAutosave.ts`, `collectionTabs.ts`, `collectionViews.store.ts` (this device's
  choices), and the Requests tab: `RequestsTab.tsx`, its tree, `RequestPreview.tsx` and `CollectionSettings.tsx`.
- `renderer/sidebar/` is the section of a collection: `collectionSidebarSection.tsx`, `CollectionSidebarRows.tsx` (its rows, with the folders shown
  there) and `closeCollection.ts`. The tab kind `http-collection` is its Requests tab: sticky, and saved with the section.
- `shared/itemEnvironment.ts` says which environment a request or folder uses, and `shared/valueRules.ts` what a request's own values may hold.
  `renderer/collections/itemEnvironments.ts` asks it for the open collection, `renderer/request/EnvironmentSection.tsx` edits both.
- `renderer/request/` is one request in its tab: `RequestPane.tsx`, a file per section (`requestSections.ts` lists them), `sends.store.ts` (what
  runs and what it brought), `heldCredentials.store.ts`, `usePreview.ts` (what is wrong, asked of main while the user types) and `scratch.ts`
  (reads requests that an earlier version kept on this device only). `renderer/signIn/` is the sign-in of a request, folder, collection or environment.
- `shared/route.ts` has the route of an environment (an SSH host or a cluster), `main/tunnelDesk.ts` borrows its tunnels of the host,
  and `main/engine/tunnels.ts` is the worker's side of that.
- `shared/transfer/` reads and writes files: `importFormats.ts` is the table of formats (a new one is a new row), `importDraft.ts` what the
  window sees of an import and what is saved of it, `templates.ts` every place that may hold `{{name}}`. `main/engine/transferDesk.ts`
  does it in the engine's process, so that a file of 20 MB holds up nothing; `main/transfers.ts` stores the secrets.
  `renderer/transfer/` is the dialogs: `importPlan.ts` (what goes where, in which order), `import.store.ts`, `saveImported.ts`.
- `shared/checks/` is what a reply is checked for: `prepareChecks.ts` (fills in what is expected, and says which variables may take a
  captured value), `evaluateChecks.ts` (pure, for the engine now and a runner later), `captureValues.ts`, `replyJson.ts`.
  `main/engine/inspectReply.ts` runs them on the unmasked body, `main/capturedValues.ts` keeps what was captured.
  `renderer/request/checks/` edits them, `renderer/response/ChecksPanel.tsx` shows the results.
  A check that asks a database is made in main instead, once the reply is there: `main/checks/databaseChecks.ts` asks,
  `shared/checks/databaseFinding.ts` compares. `main/run/queryRows.ts` gets the rows of a run from a query. Both go through
  `@host/main/readOnlyQuery`, and `renderer/database/QueryFields.tsx` edits both.
- `shared/run/` is a run of a folder or a collection: `runPlan.ts` (which requests, in which order), `dataFile.ts` (a file as rows),
  `runLimits.ts`, `verdict.ts` (what failed), `exportRun.ts` (JSON and JUnit XML). `main/run/collectionRun.ts` is one run and its report,
  `runDesk.ts` all of them, `runRows.ts` the rows that wait, `runApprovals.ts` what the user allowed for one run. `renderer/run/` is its
  tab: `prepareRun.ts` (what is asked and saved first), `runs.store.ts` (the reports, read a part at a time).
- `main/scripts/` runs a script before a request or after its reply: `scriptClient.ts` (main's side: one script at a time, in a process that
  is started when needed), `http-scripts.worker.ts` (that process), `interpreter.ts` (one run), `guestApi.ts` (the API inside the
  interpreter), `hostCalls.ts` (what it can call outside), `readOutcome.ts` (main's check of what comes back). `shared/scripts/` has the
  protocol, every limit (`scriptLimits.ts`), what a script may set (`scriptRules.ts`) and the API with its declarations (`scriptApi.ts`).
- `main/scripts/scriptedSend.ts` runs the scripts of one send, for `requestRunner.ts`: what they see and change (`shared/scripts/scriptRequest.ts`),
  what they set, and their logs. `scriptClients.ts` has one process for each collection, `allowedScripts.ts` which texts may run here.
- `renderer/request/scripts/` edits the scripts (`ScriptsSection.tsx`), knows which were typed here (`typedScripts.ts`), and asks about the
  others (`allowScripts.ts`, `ScriptReviewDialog.tsx`). `renderer/response/ScriptsPanel.tsx` shows what they logged.
- `main/engine/live/` follows a connection that stays open: `frames.ts` (the WebSocket frames), `webSocket.ts` (one connection), `handshake.ts`,
  `eventStream.ts` (events out of a body), `liveLog.ts` and `liveDesk.ts` (the logs of all of them, masked, in the engine's process),
  `liveReply.ts` (makes a reply of it once it ends). `main/liveSends.ts` fills in the messages a user sends. `renderer/live/` shows the log
  (`LiveLogView.tsx`) and edits and sends the messages; `shared/socketRequest.ts` says what a WebSocket request is.
- `shared/mock/` says how a collection is served: `mockPlan.ts` (the route of each request), `pathPattern.ts` and `matchRequest.ts` (which
  route and example a request gets), `mockLimits.ts`. `main/mock/` serves it: `mockDesk.ts` (main's side: the servers and their logs),
  `http-mock.worker.ts` (one process for all of them), `mockHost.ts` (its commands), `mockServer.ts` (one server) and `mockReply.ts`.
  `renderer/mock/` is the tab, and `MockSync.tsx` gives a running server the changes of its collection.
- `shared/replyEntries.ts` reads checks, captures and examples of a document, `shared/examples.ts` makes an example of a reply.
- `renderer/single/` is the requests in no collection: `defaultCollection.ts` (the collection that holds them), `newRequest.ts`, `moveRequest.ts`,
  `moveOldRequests.ts`. `shared/singleRequests.ts` has the edits.
- `renderer/connection/` is the connection dialog's kind, `renderer/home/` the API Client place on Home: single requests as files, and the environments.

## Rules

- **A secret's value never leaves main.** `HttpEnvironmentSummary` is what the window gets: names only. `summaryOf` names each field
  it passes on, never a spread of what is sealed. The window changes secrets by id (`HttpEnvironmentChange`): one it does not mention
  is kept, so a stale form cannot drop a secret that just synced.
- A save merges into what is stored, so settings this version does not know are written back. An environment that cannot be read is
  listed with a `problem` and never saved over.
- An environment whose filled-in base URL names this machine is local-only (`isLocalOnlyEnvironment`).
- Text made from a secret is a `MarkedText`. Join, encode and mask it with `markedText.ts`; never take `.text` into something shown,
  logged or stored.
- What the engine answers is masked already: header names and values, errors, certificate names, encodings. New text from a server goes
  through `KnownSecrets.hide`. It also knows the forms a secret took in a redirect's host, which parsing lower-cases.
- **Nothing is sent to an origin the environment does not allow until the user agreed.** The engine pauses, its outcome is `ask`, and
  `http:answer` gives the next one. An answer nobody gives is a no. An origin that holds a secret is never remembered.
- A send ends in exactly one outcome, also after a cancel, a time limit or the end of the process, and gives back its place in the
  queue. Bodies are private files under `<userData>/http-replies/`, unmasked, and go with the process that made them.
- **Network settings fail closed.** A proxy, CA file or client certificate that cannot be used stops the send: nothing goes around it.
  A `createConnection` on a request needs `agent` left out, because with `agent: false` Node ignores it and dials the target itself. A
  TLS connection to a proxy, or through one, always gets `identityOptions`: Node otherwise checks for the name in `Host`, or for
  `localhost`.
- **A route fails closed too.** Every hop dials `openTunnel`'s socket or is not made. It borrows a tunnel of its own and hangs up in
  `performHop`'s `finally`; main also gives back what a dead worker held. A tunnel only changes where the socket leads: `Host`, SNI and
  the certificate check are the URL's (`identityOptions`), with `socketPath` and `agent: false`. A cluster ends at one Service or pod
  whatever the URL says, so `routeRefusal` keeps it to the base URL's origin, before any question and after each redirect.
- The host's tunnels were made for databases and say so: `tunnelDesk.ts` words what they report for a request.
- **A file is read only if the user picked it on this device** in the system's dialog (`main/fileGrants.ts`): for a request by its id,
  for an environment when it is saved. A path in a collection, a synced environment or an IPC call is a claim, not a permission.
- **Tokens stay on this device**, in the host's `connection_secrets`, and the window gets only `HttpSignInStatus`. Token requests go
  through the engine like any other, without redirects or cookies. A sign-in address reaches the system browser only after
  `isSafeSignInAddress`: it can come from someone else's collection. Text of a token server is masked before it is shown.
- Cookies live in the engine's process, one jar per environment, and go with it. A list has no values; one is revealed at a time.
- Tests drive the engine against servers on this machine (`main/engine/testing/`); `e2e/http-environment.spec.ts` in the host does it
  through the packaged extension.
- **A collection has one copy in the window, whatever tabs show it.** Tabs change it with `editCollection` and an edit from
  `shared/collectionEdits.ts`, which spreads what it copies: fields and items this version does not know survive every edit.
- A save sends the text the edits were made on (`baseText`), and main merges it with what is stored now. While edits are unsaved, a
  change from elsewhere is not loaded over them. Once nothing is unsaved, it follows the list again (`reconcileCollections`). A document that
  cannot be read is a problem shown in the tab, never an empty collection.
- A collection holds no secret and nothing of one device: the chosen environment, the selection, closed folders and what the sidebar shows are in
  `collectionViews.store.ts`.
- **A request is edited and sent in its own tab only.** The Requests tab shows what it is and would be sent with; nothing there changes or sends one.
  It reads the request through `requestDetail` and `historyUrl`, which mask a credential typed as plain text: show no field of it past them.
- **The user reads "API Client"**, never "HTTP client". "HTTP" stays for the protocol, and in every id, channel, table and file name.
- **A request in no collection is in the default collection**, a document with `isDefault`, made with the first one. It is hidden as a document, its
  requests are listed instead, and it is not renamed, deleted, exported or linked to a folder. Two devices can each make one: both are kept, and numbered.
- Moving a request writes it to the target before it leaves the source, under the same id, so that a failure leaves two and never none. Its tab stays as it
  is: `openStored` has the target there before the tab changes to it, `moveSends` takes the reply along, and `RequestPane` is keyed by the request alone.
- **A move never changes in silence what a request is sent with.** `planMove` compares both places: another environment when either is production, another
  sign-in and a variable that stays behind are asked about first. `moveRequest` does only the plan that was agreed to, and takes back what it stored when that
  no longer holds. The move at the start asks nothing, so it leaves a request where anything would change.
- **What was agreed to is what is sent.** While a question is open, sync can change anything. `sendRequest` and `prepareRun` compare the request, its
  environment and whether that is production with what they asked about: before a typed credential is saved, and again after it. The only difference
  allowed is the reference that saving wrote (`writtenReferences.ts`), and a credential goes only where `credentialTargets` said before the question.
- A question about production comes only for a request that can be sent: `knownProblems` looks before it, and is no permission. Main looks again at every send.
- An empty value under the name of a secret is a problem, not "nothing": it would replace the secret.
- Every write of a collection goes through `enqueueWrite`, with a tab or without one (`changeCollection`), so that no two start from the same text.
- `renderer/icons.tsx` has the three logos: `ApiClientIcon` for the whole and for a section's header, `CollectionIcon` for one collection, `EnvironmentIcon`
  with the `stage` where it stands for one environment. Their colours are `--logo-request`, `--logo-reply` and the stages' tokens, and
  stay as they are where the text around them changes. Under 20 px they are drawn with less detail.
- A request that is on this device only is removed from there after the default collection was saved with it.
- A tab that belongs to a collection gives `collectionSectionKey` as its `sectionKey` and is found by `tabCollectionId`, or closing the section
  leaves it behind. In `CollectionSidebarRows` every tab has a row: its own, or the tree row of its request while that is in sight.
- **`resolveItemEnvironment` alone says which environment is used**: the request's own, that of the closest folder, then the outer one (of the
  collection, or the block, widget or assistant that sends). Whatever asks, judges or saves takes the effective one, never `collectionViews`. One that is
  not on this device is an error where it is named, never a reason to try the next: that could be production.
- When the effective environment is not the outer one and either is production, every send asks, with both names (`confirmChange.ts`), in the one
  question there is. A run asks once for all its environments (`prepareRun.ts`), before anything else and after it has found every one of them.
- **A request's own values never widen what an environment allows.** Its origin, route and the assistant's policy come from the environment's own
  `baseUrl` and variables. A credential among them is a problem in main (`valueProblems`) and held back in the window (`changeValues`).
- **The window never holds a whole body.** It asks for an index of pages, then for the pages in view. Index, search and drawing cut a
  body with the same `eachRow` and the same page ends, so a position means the same place in all three. A body can be 100 MB: a step of the
  engine ends after about 100 ms or 1 000 matches, and cancelling is not asking for the next one.
- A view of a body is made from its masked text. Only `http:save-body` and a download write the bytes as the server sent them, to a file
  the user picked in the dialog that main opens; the window only suggests a name, and main cleans it (`shared/fileName.ts`).
- **A cell of a table is JSON as the server wrote it**, masked, until it is shown or stored: never `JSON.parse` a number out of it.
  JSON is exported from those texts; the other formats go through the host's export.
- **Rows go into a database only through `@host/renderer/tableImport`**, which offers the connections, asks on production and writes the
  file. The columns named are the table's own, never a key of the reply. Numbers go as text, for the column's type to read. A masked value
  is never inserted before the user chose what to do with it.
- **A preview loads, runs and follows nothing.** Three things see to it, each on its own: `previewDocument` strips the page, its policy
  allows no address, and the frame has an empty `sandbox`. `e2e/http-response.spec.ts` in the host counts hits on a server.
- **A file of the user that cannot be written is explained by `writeProblemText`** (`shared/fileProblem.ts`), which never names our unfinished file.
- The history has no reply, no cookie and no credential: main masks what was typed into a request as well as secrets. A new place for
  a credential in a request needs its line in `historyTemplate`. A text body that is no JSON and names a credential is left out whole.
  Writing it never fails a send.
- **An earlier request is sent again only as its row shows it:** in that environment, and only when the history has all of it. Otherwise it
  is opened and the user is told why (`openHistoryEntry.ts`).
- **An import shows itself before it saves anything, and stores secrets first.** The window gets names, counts and sentences
  (`ImportPreview`), never a value. References follow the names the secrets were given (`contentOf`), all at once. When the collection
  cannot be saved after that, the dialog says where the secrets are and does not store them again.
- A name an import refers to and does not define is the reader's: no secret moved out of it takes that name.
- Main reads a file for an import only from its own dialog; the window sends text, never a path. A cURL command with values is filled in
  and copied by main.
- **A collection's folder is changed, and read, only by a user's action that showed the changes first** (`shared/folder/`, `main/folder/`,
  `renderer/folder/`). The files are read and written in the engine's process. The window names a folder by a pick or by its collection, and
  main never takes a path from it. The link and its base are this device's (`http_folder_links`).
  - One file per request, a directory with a `folder.yaml` per folder, `collection.yaml` at the top. Order is a number in each file with gaps
    between, so an added or moved request changes its own file only. A file keeps its name, also one a person gave it, until its item is renamed.
  - A file whose content is the same as Darang's is not rewritten, so its comments stay. A changed one is written anew, without them.
  - One file that cannot be read stops all of it, with its name. A missing `collection.yaml` or `folder.yaml` is a problem, never a deletion.
    Links are not followed, YAML aliases and tags are refused.
  - The merge is by request, with the last common state as its base, and does not decide by chance: what contradicts is asked about. After a
    write the base is what Darang had, after a read what the folder had, so that the other side's changes stay changes.
  - `planWrite` reads its own result back before anything is written. Only files that were read as items are ever removed.
  - A credential in a file that would be written stops the write until it is confirmed by its key. A device path is written as an empty one.
- **The assistant sends only what the user could predict.** Its tools (`main/ai/`) go through `sendUnattended`, which shows the filled-in
  request, secrets masked, to the host's gate before a token is asked for. `assistantPolicy.ts` rates it: another origin than the
  environment's is `destructive` whatever the method. A redirect to any other origin is not followed, and a question of the engine is answered with
  what the user approved, never with more. The model gets facts of a reply always, headers and body only when the user shares content.
  What it drafts opens in a tab unsent, and is refused when it holds a credential.
- **A credential typed into a collection is not in it.** `heldCredentials.store.ts` keeps it in memory until it is a secret of the
  environment and the field a reference; Send does that first, in the environment of the item that holds it, and sends nothing without one. Change a sign-in, a
  header or a request's own value only through `changeSignIn`, `changeCredential`, `changeHeaders` and `changeValues`. A credential that is in the document already is left there, with a warning,
  until the user makes it a secret.
- A URL without a scheme is `http` (`fillUrl`), a base URL too. Never test the text of a template for one: read what `fillUrl` or `baseOriginOf` makes of it.
- A request's tab begins with `RequestHeader.tsx`: a row as high as a query tab's, with the collection, the name (edited there) and the production mark. The
  environment of the collection is chosen in the Requests tab, never here.
- **Every box that chooses an environment is `EnvironmentSelect`**, with "New environment…" (chosen once it is saved) and an edit button per row. Only the
  import has a box of its own: it says where secrets go, and makes the environment itself.
- What a `{{variable}}` in the URL stands for is `variableDetail`'s to say: it asks `createVariableScope` for the value and its origin, and shows no secret
  and nothing that looks like a credential. `useVariableCard` measures the text, as nothing may lie over the field and take the click that places the cursor.
  Its card lies over the sections, so it comes only for a pointer that rests on the variable: one on its way to a section must reach it.
- **A box whose text may hold a variable is a `VariableInput`**, whose `{{}}` button lists what `variableChoices` finds. The form around it says which variables there are
  (`VariablesOffered`); without that there is no button. A box that refuses a secret or a captured value says so (`refusesSecrets`), and does not offer one. A
  credential is replaced whole, behind its scheme (`replacedAt`, `credentialStart`), and in a `Cookie` header only the value of the cookie the cursor is in.
- The headers offered by name, and their usual values, are in `shared/headerSuggestions.ts`: none that the engine sets, and no value for one that holds a credential.
- An environment that is named and not on this device reads `NOT_ON_THIS_DEVICE` in every row and box, never "No environment", which is a choice.
- What is wrong with an address shows once typing stops, never of an earlier text (`usePreview`), in room that is always there: nothing under the URL moves.
- The URL field shows the URL and `params` as one (`shared/urlParams.ts`). A pair that would not be sent as it is written stays in the URL.
- **Checks run in the engine, on the body as it came, and their results are for the window:** masked, then cut, never with the length of a
  secret. What could not be looked at has failed: an unknown kind, a body that is cut, a variable without a value. A pattern comes from
  the collection, so it runs under `node:vm` with a time limit (`matchPattern.ts`).
- **A database gets values as bound parameters only, and no secret of the environment**, not through a variable that holds one either: a
  database logs what it is asked. A captured value may go there. `{{name}}` in the text of a query is refused, not filled in.
- A database check has the variables as they are after the reply. It is made for a send of the user's and in a run, never for an
  unattended send: nobody agreed to it there.
- **A captured value is treated like a secret.** Its kind in the scope is `captured`, and what is made from it is a `MarkedText`. The engine
  learns it before the body can be read, so the reply it came with is masked too. `exchange.ts` is the one place that takes the values out
  of an outcome. Every scope in main gets them (`CapturedValues.valuesOf`), and everything that masks (`secretsOf`).
- **In a run, a request that was to capture a value and did not leaves that name without one** (`main/run/outdatedValues.ts`): what was captured
  before can be another user's session, and nothing of the environment or the collection stands in for it. The assistant's `http_run` is a run too.
- A captured value never stands for a secret, `baseUrl` or a variable the base URL is made of. Both `captureProblem` and
  `createVariableScope` see to it: a secret of that name can be added later. It is at most 4 KB: a pattern for much more does not compile.
- **A run lives in main and sends through `RequestRunner.sendInRun`**, with the environment as it was when the run began. The window gets
  `http:run-changed` a few times a second at most, and reads the entries it does not have. What a run sent is not in the history.
- A run asks on production once, before it starts, and about an address once: a yes holds for the secrets and files that were named, for
  this run. Cancelling ends its state at once, and a reply that still comes is discarded.
- A report holds no reply but those of its first failures, and details of failures up to a limit. An export has no body, no captured
  value and nothing a check found: a new field of an entry goes through `exportRun.ts`, whose text must stay well-formed.
- Where the rows of a run come from is not the run's business: it takes `RunRows`. A row without a value for a column gives that name no
  value, never the environment's.
- **A script is hostile: it comes with someone else's collection.** It runs in QuickJS, never in `node:vm`, in a process that gets only what
  that script may see. No secret goes in: name it in `secretNames`, and mask or leave out what was filled in from one.
- Its memory limit is the maximum of its `WebAssembly.Memory`; the interpreter's own limit does not hold there. Every run gets a new instance.
  The interpreter looks at the clock between steps, not within a long one, so main ends the process a moment after the limit.
- A script runs only when its very text was allowed on this device (`http_allowed_scripts`): main checks it for every send, whoever asks. The
  window allows what the user typed here or agreed to after reading it, and nothing else.
- **Only `ScriptsSection`'s change event says that a script was typed**, never the document. The editor also reports a text that sync put into
  it (`isSameScript`). A script from elsewhere stays one whatever is typed into it, until it is allowed: `originOf` follows it from text to text, also when an undo brings it back.
- Everything that sends goes through `ensureScriptsAllowed` first (`startSend`, `prepareRun`). It allows exactly the texts it showed, whole, with
  characters that cannot be seen named (`shownScript`).
- A script before the request that fails, or waits at its top level for what never happens, stops the send. After the reply it is a warning.
- Scripts an import kept (`importedScripts`) never run, and are in no count of scripts. `ImportedScripts.tsx` shows them, `importedScriptsOf` reads them.
- A script changes the template, not the filled-in request: a secret is `{{name}}` to it and is filled in afterwards. Captured values are plain
  text to it, so `SendScripts.marked` finds them again in what is sent, and `mayHold` names all it could read: the user is asked about them before
  the request goes to another server.
- The host never reads an object of a script. `guestApi.ts` passes texts, as JSON, and bytes; `hostCalls.ts` trusts neither, since a script can
  break the API around it. No text of a script or a request becomes a part of source code.
- What the process answers is checked again in main, and one thing out of place ends it. A new field of an outcome needs its line in
  `readOutcome.ts`, a new global its entry in `SCRIPT_GLOBALS` and in the list of what a script can reach (`hostileScripts.test.ts`).
- **An example is in a document that syncs.** `makeExample` drops cookies and credential headers, masks the credentials a body names, and leaves
  out a body where that is not certain, or that was not read whole. Every way in goes through it, an import too, and through a size limit.
- A new list on a request is optional in the reader, and `emptyLists` starts it for new requests: two devices that each add a first entry
  then merge. An entry of an unknown kind, or whose operator is not one of its kind, stays `unsupported` as it was written.
- **A live connection is a send that has not ended.** It takes the same way (`sendRequest.ts`, `performHop`), so the questions, routes, proxy and
  certificates are those of every request, and its outcome is a reply. Never open one past them, with a library or in the window.
- What goes into a live log is masked before it is cut, and once more when a secret is learned later. A message is asked about like a request: a
  secret goes only to an address the environment names or the user agreed to for this connection.
- **A tool sends through `sendGated` only** (`main/ai/gatedSend.ts`): one request, one question. `http_run` has no yes for many, ends at the first
  no, keeps no reply and asks no database. What a check found, and every text a script made, is content of the reply: it goes under its own
  heading, and only where the environment shares content.
- `http_live_messages` reads and does nothing else. `LiveSends.openIn` gives it the connections of the one environment it was opened for, and
  `HttpAccess.readLive` refuses any other id.
- **What the assistant proposes for a saved request is asked about in our own dialog** (`renderer/assistant/`), whole, each time. Its actions are
  `safe` for the host only so that there are not two questions; one that changes something without `askAboutDraft` or a confirm asks nothing.
- **A drafted script is one from elsewhere**: `noteForeign` before it is saved, never `noteTyped`. The yes that saves it does not allow it.
- The assistant starts a mock server with "Let web pages use it" off, in the view too, since `MockSync` gives the server what the view says.
- A WebSocket works only in the request's own tab. Runs, notebooks, dashboards and the assistant refuse it, and wait for the end of an event stream.
- **A mock server listens on `127.0.0.1` only**, a constant that nothing passes in. It refuses a request whose `Host` is not this machine's
  with its port: a web page can make its own name lead here.
- **It starts only by the user's click in its tab, or their yes to the assistant**, never with the app, a tab or a collection. It ends with its collection, its folder's link, the
  workspace and the window that started it, also when that is only loaded again.
- Web pages may read it only while the user lets them, which is not kept for the next start, and never with credentials. The `Access-Control-`
  headers of an example are left out: they are what another server allowed.
- Of a request, its log has the method, the path and the names in its query. Never a value of the query, a header or a body.
- Paths are compared by hand (`matchesText`), never with a regular expression made of a template.
- **Other documents name a request by its ids, and hold nothing else of it** (`shared/blocks/`): a notebook block and a dashboard widget. The
  request is read from its saved collection each time. What is gone is named on screen, and the ids stay.
- **A notebook block sends only when its Send is clicked**, through `sends.store.ts` under a key of its own, so every question is asked as in
  the request's tab.
- **A widget only reads, and never asks.** `main/widgetRows.ts` judges the filled-in request: GET or HEAD without a header that overrides
  the method, to an origin the environment knows. Anything else is refused with a reason, which `rowsProblem.ts` words. Its sends are not in
  the history, capture nothing, and leave no reply behind.
- No other API client's product name in code, UI text, tests or fixtures.
