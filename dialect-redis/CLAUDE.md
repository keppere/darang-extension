# extensions/dialect-redis/ — Redis & Valkey dialect pack

## Layout

- `manifest.ts` — `id: 'dialect-redis'`, `kind: 'dialect'`, `activation: ['onDialect:redis']`,
  `uriSchemes: ['redis', 'rediss', 'redis+sentinel']`. Pure JS (`platform: 'any'`).
- `shared/` — `redisCore` (`DialectCore`), `caps/*.ts` (table-shaped surfaces all off; `rowModel: 'none'`),
  `redisErrors.ts` (error-code extraction and connect-error classifier), `redisInfo.ts` (`INFO` parser,
  `server_name`-first version label, database-list fallback), `redisConnectionString.ts` (URI parser for
  `redis://`, `rediss://`, `redis+sentinel://`), `redisConfig.ts` (`RedisOptions` merged onto `ConnectionConfig` as
  `redisOptions`: mode, Sentinel master name, nodes and login, address map; `sanitizeRedisNetworkOptions`, saved through
  the host's `connectionInput.sanitizeNetworkOptions`), `redisNodes.ts` (`host:port` lists and the address map),
  `redisKeys.ts` (the key browser's shapes: `RedisBytes`, the per-node SCAN cursor, value pages, the capped key
  deduper), `redisModules.ts` and `redisFtMapper.ts` (R11), `ops.ts` (the `redis.*` dialect ops and their request checks), `ipc.ts`
  (`redis:*` channels).
  Process-neutral: no Node, Electron or React imports.
- `main/` — `redisMain` (`DialectMain`: export unsupported, Redis assistant profile) via `defineMainExtension`;
  `handlers.ts` validates each `redis:*` request and runs its op with `ctx.dialects.callOp` (cancel by `requestId`).
- `worker/` — `RedisAdapter` (`RedisAdapter.core.ts` on the D3a client model, `.keys.ts` (paged SCAN through
  `redisScan.ts`, key metadata), `.values.ts` (typed paged reads), `RedisAdapter.unsupported.ts`,
  `redisSocketOptions.ts`, `redisSentinel.ts`, `redisCluster.ts`, `.modules.ts` for RedisJSON and Search) using `redis` v5 (`node-redis`), bundled into the worker half (not a
  production dependency; invariant 7). `ops.ts` maps the ops onto it; `redisCommand.ts` sends every key-browser command
  with the binary-safe type mapping; `redisBytes.ts` turns Buffers into `RedisBytes`.
- `renderer/` — `redisConnectionUi` (network sections + `SentinelFields.tsx`: the Mode control, Sentinel and Cluster
  fields, the address map in Advanced), `redisUi`, `redisEditorUi`, `redisResultsUi`, `redisIcon`, `RedisTelemetryProvider`.

## Values and saved tabs

- What an editor shows is what it saves, so JSON is never re-serialized: `JSON.parse` rounds integers above 2^53. Indent and
  unwrap it as text (`shared/redisJsonText.ts`).
- Every tab kind registered with `persisted: true` needs its `onTabKind:<id>` in the manifest's `activation`; without it a
  restored tab says that the extension is not installed. It is also drawn before its connection is open: wait for
  `useHostConnectionStatuses()` before the first request.
- After an edit conflict the form stays open with what was typed, and can only be closed.

## Dropped connections

- node-redis never reconnects by itself (`reconnectStrategy: false`), so a dropped client stays closed. Get a client from
  `primaryClient()`, `getMetadataClient()`, `getConsoleClient()` or `openRoleClient()` for each piece of work, never from a field kept
  across requests: these open a new one, the primary first. What was in flight fails and is not sent again.

## Sentinel mode (R10)

- `createSentinel` is only the **watcher**: it finds the master and reports failovers (`MASTER_CHANGE`). Every client
  the adapter hands out is a plain client to that master (mapped through the address map), so the D3a roles keep
  their own state as in standalone mode. Never route commands through the watcher (`sentinel.use` / `acquire`).
- On a failover `followMaster` destroys **every** client of the demoted master (an edit or console session in flight
  fails instead of writing to a replica) and reopens the primary; the other roles reopen on their next use. Code that
  needs the primary awaits `primaryClient()`, which waits for that reopen; `requirePrimaryClient()` does not.
- Sentinel through an SSH or Kubernetes tunnel is refused at connect (`REDIS_SENTINEL_TUNNEL`, decision Q3, #491).
- `sentinelPassword` lives in `redisOptions`, sealed with the rest of the connection; it never goes into a log.

## Cluster mode (R9)

- `worker/redisCluster.ts`: `createCluster` (seeds = Host/Port plus `clusterNodes`, one login in `defaults`, the
  address map as `nodeAddressMap`, `minimizeConnections`, masters only) wrapped as `RedisClusterClient`, a
  `ManagedRedisClient`. Each D3a role is its own cluster instance (`duplicate`), so console, edit, subscriber and tail
  connections keep their own state per node. A cluster serves db0 only (`REDIS_CLUSTER_DB`).
- Routing: `routingKey(args)` picks the first key by command shape (container subcommands, `XREAD … STREAMS`,
  numkeys forms, `BITOP`); keyless commands go to any master. `WATCH key` pins a transaction to its key's node; a bare
  `MULTI` waits for its first keyed command to choose the node; `EXEC`/`DISCARD` end the pin. `DBSIZE`, `KEYS`,
  `INFO`, `FLUSHDB`/`FLUSHALL` and `RANDOMKEY` fan out to every master (summed, joined, labelled by node); a console
  `SCAN` is refused (`REDIS_CLUSTER_SCAN`). `CROSSSLOT` and `CLUSTERDOWN` get plain messages and keep their codes.
- Key browser: `scanCluster` runs `scanPage` over the masters. Node ids are `firstSlot@host:port`, so a shard keeps its
  name across a failover while a new master address restarts its cursor (`alignClusterCursor`); a node that fails
  mid-page makes the slot map be read again (`rediscover`) and the page retried, then `REDIS_CLUSTER_CHANGING`. A page
  reports `restartedNodes` and the key tree says so. The renderer's key deduper covers the repeats.
- Console cancel never uses `CLIENT UNBLOCK` in a cluster (client ids are per node): it reopens the tab's own client.
- Pub/Sub: classic channels work as in standalone; sharded channels (`SSUBSCRIBE`/`SPUBLISH`) are a mode of the tab.
- The Cluster tab (`renderer/cluster/RedisClusterTab.tsx`, op `redis.clusterOverview`) reads `CLUSTER INFO` and
  `CLUSTER NODES` from one master and each master's INFO; its navigator row shows only in Cluster mode (the host's
  `DatabaseChildDef.visible`).
- Refused through an SSH or Kubernetes tunnel at connect (`REDIS_CLUSTER_TUNNEL`, decision Q3, #491).
- Tests: `RedisAdapter.cluster.integration.test.ts` against a 3+3 cluster (`REDIS_CLUSTER_TEST_PORT`;
  `REDIS_CLUSTER_FAILOVER=1` kills the slot-0 master mid-scan, `REDIS_CLUSTER_RESTART` brings it back) and
  `e2e/redis-cluster.spec.ts`.

## Key browser data rules (R2)

- A key, field, member or value crosses IPC as `RedisBytes` (`{ bytes: base64, display, isUtf8 }`, canonical base64) and is
  addressed by its bytes. Integers, big numbers, doubles, lengths, TTLs and cursors cross as strings. `Number` is used only
  on values bounded far below 2^53: string, list and sorted-set lengths (under 2^32) and offsets, which `valueCursor` checks
  as safe integers first.
- A value page's cursor has its type's shape (`valueCursor`): a decimal `*SCAN` cursor for hash and set, an offset for list
  and sorted set, the last stream id for stream; another shape is `EINVAL`.
- SCAN is pull-based: one call returns a page (key target or time budget) and a per-node cursor map. Only a `0` cursor
  finishes a node, so a sparse `MATCH` returns empty pages with a cursor rather than ending early; the budget keeps a call
  from holding the worker. Reads run on the database's metadata client (`getMetadataClient`), never the console's.
- A field the server or a restricted ACL user may refuse (`MEMORY USAGE`, `OBJECT ENCODING`) reads as null
  (`sendOptional`), not as an error.

## Key browser UI (R3)

- `redisRenderer` contributes a `Keys` child under every database via `DialectRendererPack.databaseChildren` and
  registers the lazy, persisted `redis-keys` tab kind inside `activate(ctx)`. One tab is kept per `(connectionId, database)`.
- `shared/redisKeyTree.ts` groups `RedisBytes.display` segments by `redisOptions.keyDelimiter` (default `:`, 1–8 chars,
  overridable in the tab toolbar and persisted on the tab payload). Empty segments stay visible as `(empty)` folders;
  every leaf keeps its exact `RedisBytes` and is addressed by canonical base64 `bytes`.
- `renderer/keys/useRedisKeyScan.ts` pulls sequential `redis:scan-keys` pages (at most one in flight) up to
  `REDIS_KEY_LOAD_LIMIT` (10 000) with `createKeyDeduper`, raising the target by 10 000 on Load more and cancelling
  in-flight requests via `redis:cancel` on filter change, refresh or unmount. Types come from `redis:key-types` only for
  viewport-rendered leaf rows reported by `VirtualTree`, batched per animation frame in chunks of at most `REDIS_KEY_TYPES_MAX`.
- `renderer/keys/RedisValueViewer.tsx` is strictly read-only in R3 (editing arrives in R4): string Text/JSON/Hex with
  1 MB truncation notice, paged virtualized viewers for hash, list, set, zset and stream, plus `missing` and `other`.
- Never log key names or values in `log.child('redis-keys')`; log ids and op names only.

## Key editing (R4)

- Writes are the dialect ops `redis.editValue`, `redis.createKey`, `redis.setKeyTtl`, `redis.renameKey` and
  `redis.deleteKey`, all `writes: true` (the worker host refuses them on a read-only connection) and all passed
  through `guardRedisCommands` in `RedisAdapter.edits.ts` as well.
- `worker/redisEditPlan.ts` is pure: per edit kind, the checks read under `WATCH` (always `TYPE` first, then what the
  editor loaded: the string, the hash field's value, the list element at its index, membership or the score), the
  optional reads (a hash field's `HPEXPIRETIME`) and the writes for `MULTI … EXEC`. `runEditPlan` runs it on a leased
  edit client and releases it. A failed check, a `WRONGTYPE` while checking or a null `EXEC` is `REDIS_CONFLICT`; a
  name already taken is `REDIS_EXISTS`.
- Data-preserving rules: a string save is `SET … KEEPTTL`; a hash field rename keeps its field TTL where the server has
  them (Redis 7.4+); a list element is removed by its index (`LSET` to a unique tombstone, then `LREM 1`), never by
  value; renames are `RENAMENX` unless the user chose to replace, and in cluster mode both names must share a slot
  (`CLUSTER KEYSLOT`). Strings over the 1 MB read limit stay read-only.
- Only an error's message crosses IPC to the window, so the renderer tells a conflict and a taken name apart with
  `redisEditFailureCode` (the worker's messages are shared constants in `shared/redisEdits.ts`). Keep the two in step.
- Byte inputs (`RedisEditDialogs.tsx`) open in hex when the loaded bytes are not UTF-8, so an untouched save writes the
  same bytes back. The keys tab payload carries `readOnly` from the connection when it opens; the pane then views only.

## Server info (R6)

- `RedisTelemetryProvider` (`renderer/telemetry.ts`) sends one Redis command per panel query (`INFO clients`,
  `INFO stats`, `INFO commandstats`, `INFO keyspace`, `MEMORY STATS`, `CLIENT LIST`, `CLIENT KILL ID <id>`,
  `SLOWLOG GET 128`, `SLOWLOG RESET`, `LATENCY LATEST`). Pure parsers in `shared/redisTelemetry.ts` read rows in
  the exact shape `mapRedisReply` produces (`{ value }` for scalars, `{ field, value }` for `MEMORY STATS`,
  `{ '#', value }` JSON arrays for `SLOWLOG`/`LATENCY`).
- `RedisTelemetryProvider` overrides Insights labels (`Clients`, `Keyspace hit ratio`, `Commands`, etc.) and adds
  two extra cards: `memory` (`MEMORY STATS`, skipping nested `db.*` entries) and `keyspace` (`INFO keyspace`).
- In `RedisAdapter.query`, when `opts?.sessionKey === undefined` and the document is a single read-only telemetry
  command (`INFO`, `CLIENT|LIST`, `SLOWLOG|GET`, `LATENCY|LATEST`, `MEMORY|STATS`), `RedisAdapter.info.ts` runs it
  on `getMetadataClient(<target db>)` with `CONSOLE_TYPE_MAPPING` and `mapRedisReply`. Writes (`CLIENT KILL`,
  `SLOWLOG RESET`) stay on the normal console path and its D5 guard.
- `NOPERM` and `ERR unknown command` refusals from telemetry commands are rethrown with a message naming the
  command and saying the connection's ACL user is not allowed to run it; only connection id and command name are
  logged.
- `aiContextQueries` uses `CLIENT LIST` (`parseRedisAiRunning`, command name only) and `INFO commandstats`
  (`parseRedisAiCommandStats`, top 20 commands by calls). Never offer `SLOWLOG` there: its arguments carry key
  names and values.
- Throughput buckets: deletes and inserts from `REDIS_THROUGHPUT_GROUPS`, then `fetched` / `updated` by the static
  catalog's `readonly` / `write` flag; commands with neither (INFO, PING, CLIENT…) and unknown ones count nowhere.
- Terminate in Logs & Queries runs via `runConfirmedInternal` (its own dialog is the confirmation), so `CLIENT KILL`
  runs and any failure renders inline in the running-queries panel.

## Pub/Sub (R7)

- Data streams worker → window over a host dialect MessagePort stream (`redis.pubsub`, posted on `redis:pubsub-port`
  listed in `manifest.ipc.portEvents`). Control stays on invoke ops (`redis.pubsubSubscribe`, `redis.pubsubUnsubscribe`,
  `redis.pubsubPublish` (`writes: true`), `redis.pubsubChannels`).
- Each Pub/Sub tab owns one dedicated subscriber client keyed by `streamId` (`openSubscriberClient`), receiving with
  Buffer mode (`bufferMode: true`, binary-safe, display truncated at 64 KiB while keeping full `size`). `PUBLISH` and
  `PUBSUB CHANNELS`/`NUMSUB` always run on the database's metadata client (`getMetadataClient`), never on a subscriber.
- Tracked channels and patterns are always unsubscribed with explicit lists (driver rule 4); stream close unsubscribes
  best-effort (1 s timeout) then destroys the subscriber client.
- `SUBSCRIBE`/`PSUBSCRIBE`/`UNSUBSCRIBE`/`PUNSUBSCRIBE` are on the D5 read-only allowlist; `PUBLISH` is refused on a
  read-only connection (`REDIS_READ_ONLY` / `EREADONLY`). Never log channel names, patterns or payloads.
- The `redis-pubsub` tab (`renderer/PubSubTab.tsx`, pure reducer `renderer/pubsubLog.ts`, capped at 2 000 entries)
  opens from `redisUi.databaseMenu` ("Open Pub/Sub"), always acks incoming batches even while paused, and cleans up
  cleanly under React StrictMode double mounts.

## Streams tools (R8)

- Reads: `redis.streamInfo` (`XINFO STREAM` + `XINFO GROUPS`), `redis.streamConsumers` (`XINFO CONSUMERS`) and
  `redis.streamPending` (the `XPENDING` summary plus one extended page after an id, exclusive, with `IDLE` and a
  consumer filter) on the metadata client. Writes: `redis.streamAction` (`XACK`, `XCLAIM … JUSTID`,
  `XAUTOCLAIM … JUSTID`, `XGROUP CREATE/DESTROY/SETID/DELCONSUMER`, `XTRIM MAXLEN|MINID [~]`), `writes: true` and
  passed through `guardRedisCommands`. `XADD` and `XDEL` stay R4's entry edits.
- `worker/redisStreamCommands.ts` is pure: the command builders and the reply readers. Replies use the binary-safe
  mapping, so RESP2 arrays and RESP3 maps both arrive as flat `[k, v, …]` lists. Stream ids and counters stay text
  everywhere (`compareStreamIds` compares them as decimals); group and consumer names travel as `RedisBytes`/base64.
- The live tail is the dialect stream `redis.streamTail` on the port event `redis:stream-port`: a leased edit client
  loops `XREAD COUNT 200 BLOCK 2000` after the last id it saw (`$` is resolved once to the newest id, so nothing added
  between reads is missed). Its cleanup destroys the client first (a graceful close would wait out the block), then
  releases it; field values past 16 KB are cut for display and the entry says so.
- The window: `renderer/keys/RedisStreamTools.tsx` wraps a stream's entry list with Groups, Pending and Live tail
  views. It stays mounted while the key reloads (`useRedisKeyValue` keeps `info` for a reload of the same key), so a
  trim's notice survives the entry reload. Destroying a group and deleting a consumer confirm first; every write is
  hidden on a read-only connection. Port claiming is shared with Pub/Sub (`renderer/portClaims.ts`).

## RedisJSON and Search (R11)

- Features come from `COMMAND INFO` of the commands themselves (`REDIS_MODULE_COMMANDS` in `shared/redisModules.ts`),
  never `MODULE LIST` or the server name (decision Q6): `redis.moduleFeatures`, read once per connection in the window
  (`renderer/keys/useRedisModuleFeatures.ts`). A refused `COMMAND INFO` means no module actions.
- JSON: a `ReJSON-RL` key opens in `renderer/keys/RedisJsonViewer.tsx` (any other unknown type keeps the plain
  message). `redis.jsonGet` reads one path (documents over 4 MB are refused); `redis.jsonSet` and `redis.jsonDel` are
  declared writes that run R4's edit plan on a leased client: `WATCH`, `TYPE` still `ReJSON-RL` and `JSON.GET` at the
  path still equal to what the editor loaded, then `MULTI … EXEC` (`REDIS_CONFLICT` otherwise). Edit and Delete show
  only where `JSON.SET`/`JSON.DEL` exist and the connection is writable; deleting `$` deletes the key.
- Search: the database child `Search` shows under db0 (Search indexes live there) and hides once the window has read
  that the server has no `FT._LIST`. `renderer/search/RedisSearchTab.tsx` lists `FT._LIST`, shows `FT.INFO`
  (`readSearchIndexInfo`, also Valkey's `backfill_complete_percent`) and runs `FT.SEARCH`, or `FT.AGGREGATE` where it
  exists (Valkey's bundle has none, and its Search answers only KNN queries over a vector attribute).
- `shared/redisFtMapper.ts` turns `FT.SEARCH`/`FT.AGGREGATE` replies (RESP2 flags `NOCONTENT`, `WITHSCORES`,
  `WITHPAYLOADS`, `WITHSORTKEYS`, `WITHCURSOR`; RESP3 maps) into rows; the console grid uses it too
  (`mapRedisReply`), with the total and any aggregate cursor as messages.

## Assistant reads

- The host's `run_select` runs what `core.readOnlyGuard` allows, in `redis` mode, in a console session of its own that it
  releases. `redisMain.aiProfile.reads` (`shared/redisAssistant.ts`) has the words the model is told and the sample query: one
  `SCAN` whose key names the host cuts to its sample size (names only, never values). The pattern can come from the model, so
  it always goes through `quoteRedisArgument`.
- `refuse` (`refuseRedisRead`) turns down reads the guard allows but nobody may be there to stop or confirm: `WAIT`,
  `WAITAOF`, `XREAD … BLOCK`, script reads (`EVAL_RO`…), transaction frames and the confirmation list, whatever the
  connection's `confirmDangerous` says. A new command that can wait goes there.
- `results` (`redisReadResults`) masks the server's own credentials at every data policy (`CONFIG GET` by
  `isSecretConfigParam`, ACL password hashes, old slow logs) and gives `*SCAN` pages and stream entries one row per
  record, since the host cuts a cell at 200 characters. It pairs commands with replies by position and shows nothing
  when they do not match. A command whose reply can hold a credential goes there.

## Driver rules (`node-redis` v5 / `redis@5.12.5`)

Verified in the R1 driver spike against Redis 8 (`8.12.2`) and Valkey 8 (`8.1.13`). Every adapter module must
follow these five rules:

1. **Normalize `ErrorReply` codes.** `node-redis` v5 surfaces every Redis server error (`NOAUTH`, `WRONGPASS`,
   `NOPERM`, `LOADING`, `WRONGTYPE`, `CROSSSLOT`, `UNBLOCKED`, `ERR`) as `SimpleError` / `BlobError` with
   `err.code === undefined`. Always pass errors through `normalizeRedisError` (`shared/redisErrors.ts`) so the
   leading uppercase Redis error token is attached as `err.code` before crossing the worker boundary.
2. **Pass `typeMapping` explicitly to `sendCommand` and avoid RESP3 `Map` decoding for binary keys.**
   `client.withTypeMapping(...)` applies to typed command helpers (`get`, `scan`, `hScan`, `incr`) and does
   **not** propagate to `client.sendCommand(args)`. Pass `{ typeMapping }` as the second argument to
   `sendCommand` (or configure `commandOptions.typeMapping` at client creation). For binary-safe hash fields,
   use `HSCAN` with `[RESP_TYPES.BLOB_STRING]: Buffer` or `sendCommand` with
   `{ [RESP_TYPES.BLOB_STRING]: Buffer, [RESP_TYPES.MAP]: Array }` (decoding RESP3 maps as JS `{}` or `Map`
   forces map keys through UTF-8). Always map `[RESP_TYPES.NUMBER]: String` and `[RESP_TYPES.BIG_NUMBER]: String`
   whenever exact integers above `2^53` matter.
3. **Enable `unstableResp3: true` on RESP3 clients.** Without it, `@redis/search` typed methods (`ft.info`,
   `ft.search`, `ft.aggregate`) throw a client-side error under RESP3. Handle both RESP2 and RESP3 `FT.*` reply
   shapes when modules are added (R11).
4. **Never call zero-arg `unsubscribe()` on a client with mixed subscriptions.** In `node-redis` v5, calling
   `client.unsubscribe()` with no channel arguments hangs indefinitely if the same client also has an active
   `PSUBSCRIBE` (the decoder waits for the server's total remaining subscription count to reach `0`). Always
   track subscribed channels/patterns and pass explicit arrays to `unsubscribe(channels)` / `pUnsubscribe(patterns)`
   / `sUnsubscribe(channels)`, and `destroy()` subscriber clients on close.
5. **Sentinel workarounds (R10).** In `createSentinel` v5.12.5: (a) keep `scanInterval: 0` (nonzero intervals
   compare unmapped `SENTINEL MASTER` addresses against the mapped `getMasterNode()` and spuriously reconnect all
   master clients every tick); (b) never call `sentinel.withTypeMapping(...)` on a shared sentinel instance (it
   mutates the parent sentinel's `#commandOptions`); (c) `PubSubProxy` ignores `nodeAddressMap`, so subscriber clients
   are opened directly on the mapped master (`openSubscriberClient`); on a failover `followMaster` destroys them
   and they reopen on next use.

## Security and logging

- Never log key names, values, passwords, secret arguments or connection URIs; log connection ids and command
  names only.
- `rediss://` defaults to `sslConfig.mode = 'verify-full'` (certificate + hostname verification on).
- Every client opened under the D3a client model (`metadataClients`, `consoleClients`, `editClients`,
  `subscriberClients`) must honour `ConnectionConfig.tunnelSocketPath` and `tlsServername`, and must be closed
  by `disconnect()`.
- Every worker write path — console runs and future write ops (R4 key editing, R7 `PUBLISH`, R8 stream `XACK`/`XCLAIM`/`XTRIM`) — must call `guardRedisCommands` (`worker/redisGuard.ts`) to enforce `REDIS_READ_ONLY` and `ECONFIRM`.
- `worker/index.ts` exports `isReadOnly(config)` (`config.redisOptions?.readOnly === true`), so the DB worker host refuses any `writes: true` dialect op on a read-only connection.
