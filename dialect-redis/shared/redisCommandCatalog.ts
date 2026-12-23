// ──────────────────────────────────────────────
// redisCommandCatalog.ts — Static fallback command catalog + parsers for
// `COMMAND INFO` and `COMMAND DOCS`.
//
// Process-neutral: shared by worker (classifier/commandDocs) and renderer (completion/hover).
// ──────────────────────────────────────────────

import { formatRedisScalar } from './redisReplyMapper';

/** Documentation entry for one Redis command or container|subcommand (used for completion and hover). */
export interface RedisCommandDoc {
  /** Uppercase command name, or `CONTAINER SUBCOMMAND` with a single space for subcommands. */
  readonly name: string;
  readonly summary: string;
  readonly syntax: string;
  readonly group: string;
  readonly since?: string;
  readonly complexity?: string;
}

/** Flag and ACL category metadata from `COMMAND INFO` or the static catalog. */
export interface RedisCommandFlags {
  /** Canonical uppercase key: `CMD` or `CONTAINER|SUBCOMMAND`. */
  readonly key: string;
  readonly flags: ReadonlySet<string>;
  readonly aclCategories: ReadonlySet<string>;
}

/** Container commands whose subcommands carry their own flags and risk (D5). */
export const REDIS_CONTAINER_COMMANDS: ReadonlySet<string> = new Set([
  'ACL',
  'CLIENT',
  'CLUSTER',
  'COMMAND',
  'CONFIG',
  'DEBUG',
  'FUNCTION',
  'LATENCY',
  'MEMORY',
  'MODULE',
  'OBJECT',
  'PUBSUB',
  'SCRIPT',
  'SLOWLOG',
  'XGROUP',
  'XINFO'
]);

/** Canonical lookup key (`CMD` or `CONTAINER|SUBCOMMAND`, uppercase) for a parsed command. */
export function canonicalRedisCommandKey(args: readonly string[]): string {
  const cmd = args[0]?.trim().toUpperCase() ?? '';
  if (!cmd) return '';
  if (REDIS_CONTAINER_COMMANDS.has(cmd)) {
    const sub = args[1]?.trim().toUpperCase();
    if (sub) return `${cmd}|${sub}`;
  }
  return cmd;
}

type CatalogTuple = readonly [
  name: string,
  syntax: string,
  summary: string,
  group: string,
  flags: readonly string[],
  aclCategories?: readonly string[]
];

// One command per line keeps the seed table readable (and the file under max-lines).
// prettier-ignore
const CATALOG_SEEDS: readonly CatalogTuple[] = [
  // Connection & server
  ['PING', 'PING [message]', 'Ping the server and receive PONG or the echoed message.', 'connection', ['fast', 'stale'], ['@fast', '@connection']],
  ['ECHO', 'ECHO message', 'Echo the given string.', 'connection', ['fast'], ['@fast', '@connection']],
  ['SELECT', 'SELECT index', 'Change the selected logical database for the current connection.', 'connection', ['fast', 'loading', 'stale'], ['@fast', '@connection']],
  ['INFO', 'INFO [section [section ...]]', 'Get information and statistics about the server.', 'server', ['loading', 'stale'], ['@slow', '@dangerous']],
  ['DBSIZE', 'DBSIZE', 'Return the number of keys in the selected database.', 'server', ['readonly', 'fast'], ['@keyspace', '@read', '@fast']],
  ['TIME', 'TIME', 'Return the current server time as [unixSeconds, microseconds].', 'server', ['random', 'loading', 'stale', 'fast'], ['@fast']],
  ['ROLE', 'ROLE', 'Return the replication role of the instance.', 'server', ['loading', 'stale', 'fast'], ['@fast', '@dangerous']],
  ['LASTSAVE', 'LASTSAVE', 'Get the UNIX time stamp of the last successful save to disk.', 'server', ['random', 'loading', 'stale', 'fast'], ['@admin', '@fast', '@dangerous']],
  ['FLUSHDB', 'FLUSHDB [ASYNC | SYNC]', 'Remove all keys from the current database.', 'server', ['write'], ['@keyspace', '@write', '@slow', '@dangerous']],
  ['FLUSHALL', 'FLUSHALL [ASYNC | SYNC]', 'Remove all keys from all databases.', 'server', ['write'], ['@keyspace', '@write', '@slow', '@dangerous']],
  ['SHUTDOWN', 'SHUTDOWN [NOSAVE | SAVE] [NOW] [FORCE] [ABORT]', 'Synchronously save the dataset to disk and then shut down the server.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['REPLICAOF', 'REPLICAOF host port | NO ONE', 'Make the server a replica of another instance, or promote it to master.', 'server', ['admin', 'noscript', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['FAILOVER', 'FAILOVER [TO host port [FORCE]] [ABORT] [TIMEOUT milliseconds]', 'Start a coordinated failover between this server and one of its replicas.', 'server', ['admin', 'noscript', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['DEBUG', 'DEBUG subcommand [arg ...]', 'Internal debugging commands (may crash or block the server).', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  // Strings
  ['GET', 'GET key', 'Get the value of key.', 'string', ['readonly', 'fast'], ['@read', '@string', '@fast']],
  ['MGET', 'MGET key [key ...]', 'Get the values of all the given keys.', 'string', ['readonly', 'fast'], ['@read', '@string', '@fast']],
  ['SET', 'SET key value [NX | XX] [GET] [EX seconds | PX milliseconds | EXAT unix-time-seconds | PXAT unix-time-milliseconds | KEEPTTL]', 'Set key to hold the string value.', 'string', ['write', 'denyoom'], ['@write', '@string', '@slow']],
  ['MSET', 'MSET key value [key value ...]', 'Set multiple keys to multiple values.', 'string', ['write', 'denyoom'], ['@write', '@string', '@slow']],
  ['SETEX', 'SETEX key seconds value', 'Set the value and expiration of a key.', 'string', ['write', 'denyoom'], ['@write', '@string', '@slow']],
  ['PSETEX', 'PSETEX key milliseconds value', 'Set the value and expiration in milliseconds of a key.', 'string', ['write', 'denyoom'], ['@write', '@string', '@slow']],
  ['SETNX', 'SETNX key value', 'Set the value of a key only if the key does not exist.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['INCR', 'INCR key', 'Increment the integer value of a key by one.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['INCRBY', 'INCRBY key increment', 'Increment the integer value of a key by the given amount.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['INCRBYFLOAT', 'INCRBYFLOAT key increment', 'Increment the float value of a key by the given amount.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['DECR', 'DECR key', 'Decrement the integer value of a key by one.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['DECRBY', 'DECRBY key decrement', 'Decrement the integer value of a key by the given number.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['APPEND', 'APPEND key value', 'Append a value to a key.', 'string', ['write', 'denyoom', 'fast'], ['@write', '@string', '@fast']],
  ['STRLEN', 'STRLEN key', 'Get the length of the value stored in a key.', 'string', ['readonly', 'fast'], ['@read', '@string', '@fast']],
  ['GETRANGE', 'GETRANGE key start end', 'Get a substring of the string stored at a key.', 'string', ['readonly'], ['@read', '@string', '@slow']],
  ['GETDEL', 'GETDEL key', 'Get the value of key and delete the key.', 'string', ['write', 'fast'], ['@write', '@string', '@fast']],
  ['GETEX', 'GETEX key [EX seconds | PX milliseconds | EXAT unix-time-seconds | PXAT unix-time-milliseconds | PERSIST]', 'Get the value of key and optionally set its expiration.', 'string', ['write', 'fast'], ['@write', '@string', '@fast']],
  // Generic / Keys
  ['DEL', 'DEL key [key ...]', 'Delete one or more keys.', 'generic', ['write'], ['@keyspace', '@write', '@slow']],
  ['UNLINK', 'UNLINK key [key ...]', 'Delete keys asynchronously in another thread.', 'generic', ['write', 'fast'], ['@keyspace', '@write', '@fast']],
  ['EXISTS', 'EXISTS key [key ...]', 'Determine if one or more keys exist.', 'generic', ['readonly', 'fast'], ['@keyspace', '@read', '@fast']],
  ['TYPE', 'TYPE key', 'Determine the type stored at key.', 'generic', ['readonly', 'fast'], ['@keyspace', '@read', '@fast']],
  ['TTL', 'TTL key', 'Get the time to live for a key in seconds.', 'generic', ['readonly', 'random', 'fast'], ['@keyspace', '@read', '@fast']],
  ['PTTL', 'PTTL key', 'Get the time to live for a key in milliseconds.', 'generic', ['readonly', 'random', 'fast'], ['@keyspace', '@read', '@fast']],
  ['EXPIRE', 'EXPIRE key seconds [NX | XX | GT | LT]', 'Set a key time to live in seconds.', 'generic', ['write', 'fast'], ['@keyspace', '@write', '@fast']],
  ['PEXPIRE', 'PEXPIRE key milliseconds [NX | XX | GT | LT]', 'Set a key time to live in milliseconds.', 'generic', ['write', 'fast'], ['@keyspace', '@write', '@fast']],
  ['PERSIST', 'PERSIST key', 'Remove the expiration from a key.', 'generic', ['write', 'fast'], ['@keyspace', '@write', '@fast']],
  ['RENAME', 'RENAME key newkey', 'Rename a key.', 'generic', ['write'], ['@keyspace', '@write', '@slow']],
  ['RENAMENX', 'RENAMENX key newkey', 'Rename a key only if the new key does not exist.', 'generic', ['write', 'fast'], ['@keyspace', '@write', '@fast']],
  ['SCAN', 'SCAN cursor [MATCH pattern] [COUNT count] [TYPE type]', 'Incrementally iterate the keys space.', 'generic', ['readonly', 'random'], ['@keyspace', '@read', '@slow']],
  ['KEYS', 'KEYS pattern', 'Find all keys matching the given pattern (blocks the server on large databases).', 'generic', ['readonly', 'sort_for_script'], ['@keyspace', '@read', '@slow', '@dangerous']],
  ['DUMP', 'DUMP key', 'Return a serialized version of the value stored at the specified key.', 'generic', ['readonly', 'random'], ['@keyspace', '@read', '@slow']],
  ['RANDOMKEY', 'RANDOMKEY', 'Return a random key from the keyspace.', 'generic', ['readonly', 'random'], ['@keyspace', '@read', '@slow']],
  ['SORT', 'SORT key [BY pattern] [LIMIT offset count] [GET pattern ...] [ASC | DESC] [ALPHA] [STORE destination]', 'Sort the elements in a list, set or sorted set.', 'generic', ['write', 'denyoom', 'movablekeys'], ['@write', '@set', '@sortedset', '@list', '@slow', '@dangerous']],
  ['SORT_RO', 'SORT_RO key [BY pattern] [LIMIT offset count] [GET pattern ...] [ASC | DESC] [ALPHA]', 'Read-only variant of SORT.', 'generic', ['readonly', 'movablekeys'], ['@read', '@set', '@sortedset', '@list', '@slow']],
  // Hash
  ['HGET', 'HGET key field', 'Get the value of a hash field.', 'hash', ['readonly', 'fast'], ['@read', '@hash', '@fast']],
  ['HMGET', 'HMGET key field [field ...]', 'Get the values of all the given hash fields.', 'hash', ['readonly', 'fast'], ['@read', '@hash', '@fast']],
  ['HGETALL', 'HGETALL key', 'Get all the fields and values in a hash.', 'hash', ['readonly', 'random'], ['@read', '@hash', '@slow']],
  ['HSET', 'HSET key field value [field value ...]', 'Set the string value of one or more hash fields.', 'hash', ['write', 'denyoom', 'fast'], ['@write', '@hash', '@fast']],
  ['HDEL', 'HDEL key field [field ...]', 'Delete one or more hash fields.', 'hash', ['write', 'fast'], ['@write', '@hash', '@fast']],
  ['HEXISTS', 'HEXISTS key field', 'Determine if a hash field exists.', 'hash', ['readonly', 'fast'], ['@read', '@hash', '@fast']],
  ['HLEN', 'HLEN key', 'Get the number of fields in a hash.', 'hash', ['readonly', 'fast'], ['@read', '@hash', '@fast']],
  ['HKEYS', 'HKEYS key', 'Get all the fields in a hash.', 'hash', ['readonly', 'sort_for_script'], ['@read', '@hash', '@slow']],
  ['HVALS', 'HVALS key', 'Get all the values in a hash.', 'hash', ['readonly', 'sort_for_script'], ['@read', '@hash', '@slow']],
  ['HSCAN', 'HSCAN key cursor [MATCH pattern] [COUNT count] [NOVALUES]', 'Incrementally iterate hash fields and associated values.', 'hash', ['readonly', 'random'], ['@read', '@hash', '@slow']],
  ['HINCRBY', 'HINCRBY key field increment', 'Increment the integer value of a hash field by the given number.', 'hash', ['write', 'denyoom', 'fast'], ['@write', '@hash', '@fast']],
  // List
  ['LPUSH', 'LPUSH key element [element ...]', 'Prepend one or multiple elements to a list.', 'list', ['write', 'denyoom', 'fast'], ['@write', '@list', '@fast']],
  ['RPUSH', 'RPUSH key element [element ...]', 'Append one or multiple elements to a list.', 'list', ['write', 'denyoom', 'fast'], ['@write', '@list', '@fast']],
  ['LPOP', 'LPOP key [count]', 'Remove and get the first elements in a list.', 'list', ['write', 'fast'], ['@write', '@list', '@fast']],
  ['RPOP', 'RPOP key [count]', 'Remove and get the last elements in a list.', 'list', ['write', 'fast'], ['@write', '@list', '@fast']],
  ['BLPOP', 'BLPOP key [key ...] timeout', 'Remove and get the first element in a list, or block until one is available.', 'list', ['write', 'noscript'], ['@write', '@list', '@slow', '@blocking']],
  ['BRPOP', 'BRPOP key [key ...] timeout', 'Remove and get the last element in a list, or block until one is available.', 'list', ['write', 'noscript'], ['@write', '@list', '@slow', '@blocking']],
  ['LRANGE', 'LRANGE key start stop', 'Get a range of elements from a list.', 'list', ['readonly'], ['@read', '@list', '@slow']],
  ['LLEN', 'LLEN key', 'Get the length of a list.', 'list', ['readonly', 'fast'], ['@read', '@list', '@fast']],
  ['LINDEX', 'LINDEX key index', 'Get an element from a list by its index.', 'list', ['readonly'], ['@read', '@list', '@slow']],
  ['LSET', 'LSET key index element', 'Set the value of an element in a list by its index.', 'list', ['write', 'denyoom'], ['@write', '@list', '@slow']],
  ['LREM', 'LREM key count element', 'Remove elements from a list.', 'list', ['write'], ['@write', '@list', '@slow']],
  ['LTRIM', 'LTRIM key start stop', 'Trim a list to the specified range.', 'list', ['write'], ['@write', '@list', '@slow']],
  // Set
  ['SADD', 'SADD key member [member ...]', 'Add one or more members to a set.', 'set', ['write', 'denyoom', 'fast'], ['@write', '@set', '@fast']],
  ['SREM', 'SREM key member [member ...]', 'Remove one or more members from a set.', 'set', ['write', 'fast'], ['@write', '@set', '@fast']],
  ['SMEMBERS', 'SMEMBERS key', 'Get all the members in a set.', 'set', ['readonly', 'sort_for_script'], ['@read', '@set', '@slow']],
  ['SISMEMBER', 'SISMEMBER key member', 'Determine if a given value is a member of a set.', 'set', ['readonly', 'fast'], ['@read', '@set', '@fast']],
  ['SCARD', 'SCARD key', 'Get the number of members in a set.', 'set', ['readonly', 'fast'], ['@read', '@set', '@fast']],
  ['SSCAN', 'SSCAN key cursor [MATCH pattern] [COUNT count]', 'Incrementally iterate Set elements.', 'set', ['readonly', 'random'], ['@read', '@set', '@slow']],
  // Sorted Set
  ['ZADD', 'ZADD key [NX | XX] [GT | LT] [CH] [INCR] score member [score member ...]', 'Add one or more members to a sorted set, or update their scores.', 'sorted-set', ['write', 'denyoom', 'fast'], ['@write', '@sortedset', '@fast']],
  ['ZREM', 'ZREM key member [member ...]', 'Remove one or more members from a sorted set.', 'sorted-set', ['write', 'fast'], ['@write', '@sortedset', '@fast']],
  ['ZRANGE', 'ZRANGE key min max [BYSCORE | BYLEX] [REV] [LIMIT offset count] [WITHSCORES]', 'Return a range of members in a sorted set.', 'sorted-set', ['readonly'], ['@read', '@sortedset', '@slow']],
  ['ZREVRANGE', 'ZREVRANGE key start stop [WITHSCORES]', 'Return a range of members in a sorted set by index, with scores ordered high to low.', 'sorted-set', ['readonly'], ['@read', '@sortedset', '@slow']],
  ['ZSCORE', 'ZSCORE key member', 'Get the score associated with the given member in a sorted set.', 'sorted-set', ['readonly', 'fast'], ['@read', '@sortedset', '@fast']],
  ['ZRANK', 'ZRANK key member [WITHSCORE]', 'Determine the index of a member in a sorted set.', 'sorted-set', ['readonly', 'fast'], ['@read', '@sortedset', '@fast']],
  ['ZCARD', 'ZCARD key', 'Get the number of members in a sorted set.', 'sorted-set', ['readonly', 'fast'], ['@read', '@sortedset', '@fast']],
  ['ZSCAN', 'ZSCAN key cursor [MATCH pattern] [COUNT count]', 'Incrementally iterate sorted sets elements and associated scores.', 'sorted-set', ['readonly', 'random'], ['@read', '@sortedset', '@slow']],
  ['ZPOPMIN', 'ZPOPMIN key [count]', 'Remove and return members with the lowest scores in a sorted set.', 'sorted-set', ['write', 'fast'], ['@write', '@sortedset', '@fast']],
  ['ZPOPMAX', 'ZPOPMAX key [count]', 'Remove and return members with the highest scores in a sorted set.', 'sorted-set', ['write', 'fast'], ['@write', '@sortedset', '@fast']],
  // Streams
  ['XADD', 'XADD key [NOMKSTREAM] [MAXLEN | MINID [= | ~] threshold [LIMIT count]] * | id field value [field value ...]', 'Appends a new entry to a stream.', 'stream', ['write', 'denyoom', 'fast'], ['@write', '@stream', '@fast']],
  ['XRANGE', 'XRANGE key start end [COUNT count]', 'Return a range of elements in a stream, with IDs matching the specified IDs interval.', 'stream', ['readonly'], ['@read', '@stream', '@slow']],
  ['XREVRANGE', 'XREVRANGE key end start [COUNT count]', 'Return a range of elements in a stream in reverse order.', 'stream', ['readonly'], ['@read', '@stream', '@slow']],
  ['XLEN', 'XLEN key', 'Return the number of entries in a stream.', 'stream', ['readonly', 'fast'], ['@read', '@stream', '@fast']],
  ['XREAD', 'XREAD [COUNT count] [BLOCK milliseconds] STREAMS key [key ...] id [id ...]', 'Return never seen elements in multiple streams, optionally blocking.', 'stream', ['readonly', 'movablekeys'], ['@read', '@stream', '@slow', '@blocking']],
  ['XDEL', 'XDEL key id [id ...]', 'Removes the specified entries from the stream.', 'stream', ['write', 'fast'], ['@write', '@stream', '@fast']],
  ['XTRIM', 'XTRIM key MAXLEN | MINID [= | ~] threshold [LIMIT count]', 'Trims the stream to a given number of items or minimum ID.', 'stream', ['write'], ['@write', '@stream', '@slow']],
  ['XACK', 'XACK key group id [id ...]', 'Marks a pending message as correctly processed.', 'stream', ['write', 'fast'], ['@write', '@stream', '@fast']],
  // Transactions
  ['MULTI', 'MULTI', 'Mark the start of a transaction block.', 'transactions', ['noscript', 'loading', 'stale', 'fast'], ['@fast', '@transaction']],
  ['EXEC', 'EXEC', 'Execute all commands issued after MULTI.', 'transactions', ['noscript', 'loading', 'stale'], ['@slow', '@transaction']],
  ['DISCARD', 'DISCARD', 'Discard all commands issued after MULTI.', 'transactions', ['noscript', 'loading', 'stale', 'fast'], ['@fast', '@transaction']],
  ['WATCH', 'WATCH key [key ...]', 'Watch the given keys to determine execution of the MULTI/EXEC block.', 'transactions', ['noscript', 'loading', 'stale', 'fast'], ['@fast', '@transaction']],
  ['UNWATCH', 'UNWATCH', 'Forget about all watched keys.', 'transactions', ['noscript', 'loading', 'stale', 'fast'], ['@fast', '@transaction']],
  // Scripting & Functions
  ['EVAL', 'EVAL script numkeys [key ...] [arg ...]', 'Execute a Lua script server side.', 'scripting', ['noscript', 'movablekeys'], ['@slow', '@scripting']],
  ['EVAL_RO', 'EVAL_RO script numkeys [key ...] [arg ...]', 'Execute a read-only Lua script server side.', 'scripting', ['readonly', 'noscript', 'movablekeys'], ['@read', '@slow', '@scripting']],
  ['EVALSHA', 'EVALSHA sha1 numkeys [key ...] [arg ...]', 'Execute a cached Lua script by SHA1 digest.', 'scripting', ['noscript', 'movablekeys'], ['@slow', '@scripting']],
  ['EVALSHA_RO', 'EVALSHA_RO sha1 numkeys [key ...] [arg ...]', 'Execute a read-only cached Lua script by SHA1 digest.', 'scripting', ['readonly', 'noscript', 'movablekeys'], ['@read', '@slow', '@scripting']],
  ['FCALL', 'FCALL function numkeys [key ...] [arg ...]', 'Invoke a Redis function.', 'scripting', ['noscript', 'movablekeys'], ['@slow', '@scripting']],
  ['FCALL_RO', 'FCALL_RO function numkeys [key ...] [arg ...]', 'Invoke a read-only Redis function.', 'scripting', ['readonly', 'noscript', 'movablekeys'], ['@read', '@slow', '@scripting']],
  // Pub/Sub
  ['PUBLISH', 'PUBLISH channel message', 'Post a message to a channel.', 'pubsub', ['pubsub', 'loading', 'stale', 'fast'], ['@pubsub', '@fast']],
  // Container subcommands
  ['CONFIG GET', 'CONFIG GET parameter [parameter ...]', 'Get the values of configuration parameters.', 'server', ['admin', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['CONFIG SET', 'CONFIG SET parameter value [parameter value ...]', 'Set configuration parameters to the given values.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['CLIENT LIST', 'CLIENT LIST [TYPE normal|master|replica|pubsub] [ID client-id ...]', 'Get the list of client connections.', 'connection', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous', '@connection']],
  ['CLIENT ID', 'CLIENT ID', 'Return the client ID for the current connection.', 'connection', ['loading', 'stale', 'fast'], ['@fast', '@connection']],
  ['CLIENT INFO', 'CLIENT INFO', 'Return information about the current client connection.', 'connection', ['loading', 'stale', 'fast'], ['@fast', '@connection']],
  ['CLIENT KILL', 'CLIENT KILL [ip:port | ID client-id | TYPE type | USER username ...]', 'Kill the connection of a client.', 'connection', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous', '@connection']],
  ['SLOWLOG GET', 'SLOWLOG GET [count]', 'Get entries from the slow queries log.', 'server', ['admin', 'random', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['SLOWLOG LEN', 'SLOWLOG LEN', 'Get the length of the slow queries log.', 'server', ['admin', 'loading', 'stale', 'fast'], ['@admin', '@fast', '@dangerous']],
  ['MEMORY USAGE', 'MEMORY USAGE key [SAMPLES count]', 'Estimate the memory usage of a key in bytes.', 'server', ['readonly'], ['@read', '@slow']],
  ['MEMORY STATS', 'MEMORY STATS', 'Show memory usage details.', 'server', ['readonly', 'loading', 'stale'], ['@read', '@slow']],
  ['OBJECT ENCODING', 'OBJECT ENCODING key', 'Inspect the internal encoding of a Redis object.', 'generic', ['readonly', 'fast'], ['@keyspace', '@read', '@fast']],
  ['ACL WHOAMI', 'ACL WHOAMI', 'Return the username of the current connection.', 'server', ['loading', 'stale', 'fast'], ['@fast']],
  ['ACL LIST', 'ACL LIST', 'List the current ACL rules in ACL config file format.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['ACL SETUSER', 'ACL SETUSER username [rule [rule ...]]', 'Modify or create the rules for a specific ACL user.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['ACL DELUSER', 'ACL DELUSER username [username ...]', 'Remove the specified ACL users and the associated rules.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['CLUSTER INFO', 'CLUSTER INFO', 'Provides info about Redis Cluster node state.', 'cluster', ['loading', 'stale', 'fast'], ['@fast']],
  ['CLUSTER NODES', 'CLUSTER NODES', 'Get Cluster config for the node.', 'cluster', ['loading', 'stale'], ['@slow']],
  ['CLUSTER SHARDS', 'CLUSTER SHARDS', 'Get array of cluster slots to node mappings.', 'cluster', ['loading', 'stale'], ['@slow']],
  ['CLUSTER RESET', 'CLUSTER RESET [HARD | SOFT]', 'Reset a Redis Cluster node.', 'cluster', ['admin', 'noscript'], ['@admin', '@slow', '@dangerous']],
  ['SCRIPT EXISTS', 'SCRIPT EXISTS sha1 [sha1 ...]', 'Check existence of scripts in the script cache.', 'scripting', ['noscript', 'fast'], ['@fast', '@scripting']],
  ['SCRIPT FLUSH', 'SCRIPT FLUSH [ASYNC | SYNC]', 'Remove all the scripts from the script cache.', 'scripting', ['noscript'], ['@slow', '@scripting']],
  ['FUNCTION LIST', 'FUNCTION LIST [LIBRARYNAME library-name-pattern] [WITHCODE]', 'List information about the functions and libraries.', 'scripting', ['readonly', 'noscript'], ['@read', '@slow', '@scripting']],
  ['FUNCTION FLUSH', 'FUNCTION FLUSH [ASYNC | SYNC]', 'Delete all functions.', 'scripting', ['write', 'noscript'], ['@write', '@slow', '@scripting']],
  ['MODULE LIST', 'MODULE LIST', 'Return all modules loaded by the server.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['MODULE LOAD', 'MODULE LOAD path [arg [arg ...]]', 'Load a module from a dynamic library.', 'server', ['admin', 'noscript', 'loading', 'stale'], ['@admin', '@slow', '@dangerous']],
  ['XINFO STREAM', 'XINFO STREAM key [FULL [COUNT count]]', 'Get information about a stream.', 'stream', ['readonly'], ['@read', '@stream', '@slow']],
  ['XINFO GROUPS', 'XINFO GROUPS key', 'List the consumer groups of a stream.', 'stream', ['readonly'], ['@read', '@stream', '@slow']],
  ['COMMAND DOCS', 'COMMAND DOCS [command-name [command-name ...]]', 'Get array of specific Redis command documentation.', 'server', ['loading', 'stale'], ['@slow', '@connection']],
  ['COMMAND INFO', 'COMMAND INFO [command-name [command-name ...]]', 'Get array of specific Redis command details.', 'server', ['loading', 'stale'], ['@slow', '@connection']],
  ['JSON.GET', 'JSON.GET key [path [path ...]]', 'Return the value at path in JSON serialized form.', 'json', ['readonly', 'fast'], ['@read', '@json', '@fast']],
  ['JSON.SET', 'JSON.SET key path value [NX | XX]', 'Set the JSON value at path in key.', 'json', ['write', 'denyoom'], ['@write', '@json', '@slow']],
  ['JSON.DEL', 'JSON.DEL key [path]', 'Delete a value from a JSON document.', 'json', ['write'], ['@write', '@json', '@slow']]
];

/** Static fallback command documentation catalog (used when `COMMAND DOCS` is unavailable). */
export const STATIC_REDIS_COMMAND_DOCS: readonly RedisCommandDoc[] = CATALOG_SEEDS.map(
  ([name, syntax, summary, group]) => ({ name, syntax, summary, group })
);

/** Static fallback command flags indexed by canonical `CMD` or `CONTAINER|SUBCOMMAND` key. */
export const STATIC_REDIS_COMMAND_FLAGS: ReadonlyMap<string, RedisCommandFlags> = new Map(
  CATALOG_SEEDS.map(([name, _syntax, _summary, _group, flags, aclCategories]) => {
    const key = name.replace(/\s+/, '|').toUpperCase();
    return [
      key,
      {
        key,
        flags: new Set(flags),
        aclCategories: new Set(aclCategories ?? [])
      }
    ];
  })
);

function normalizeFlagToken(value: unknown): string {
  return formatRedisScalar(value).toLowerCase();
}

function parseCommandInfoEntry(entry: unknown, out: Map<string, RedisCommandFlags>): void {
  if (!Array.isArray(entry) || entry.length < 3) return;
  const rawName = formatRedisScalar(entry[0]).trim();
  if (!rawName) return;
  const key = rawName.toUpperCase();

  const flags = new Set<string>();
  const rawFlags = entry[2];
  if (Array.isArray(rawFlags) || rawFlags instanceof Set) {
    for (const f of rawFlags) flags.add(normalizeFlagToken(f));
  }

  const aclCategories = new Set<string>();
  const rawAcl = entry[6];
  if (Array.isArray(rawAcl) || rawAcl instanceof Set) {
    for (const c of rawAcl) aclCategories.add(normalizeFlagToken(c));
  }

  out.set(key, { key, flags, aclCategories });

  // Subcommands sit at index 9 in Redis 7+ / Valkey 8 `COMMAND INFO` replies.
  const subcommands = entry[9];
  if (Array.isArray(subcommands)) {
    for (const sub of subcommands) {
      parseCommandInfoEntry(sub, out);
    }
  }
}

/**
 * Parses a `COMMAND INFO` (or `COMMAND`) reply from Redis 7/8 or Valkey 8 into a lookup map
 * keyed by canonical uppercase `CMD` or `CONTAINER|SUBCOMMAND`.
 */
export function parseCommandInfoReply(reply: unknown): Map<string, RedisCommandFlags> {
  const out = new Map<string, RedisCommandFlags>();
  if (!Array.isArray(reply)) return out;
  for (const entry of reply) {
    parseCommandInfoEntry(entry, out);
  }
  return out;
}

function asEntries(value: unknown): Array<[string, unknown]> {
  if (value instanceof Map) {
    return Array.from(value.entries(), ([k, v]) => [formatRedisScalar(k), v]);
  }
  if (Array.isArray(value) && value.length % 2 === 0) {
    const pairs: Array<[string, unknown]> = [];
    for (let i = 0; i < value.length; i += 2) {
      pairs.push([formatRedisScalar(value[i]), value[i + 1]]);
    }
    return pairs;
  }
  if (typeof value === 'object' && value !== null && !(value instanceof Uint8Array)) {
    return Object.entries(value as Record<string, unknown>);
  }
  return [];
}

function formatArgSpec(argValue: unknown): string {
  const fields = new Map(asEntries(argValue));
  const token = fields.has('token') ? formatRedisScalar(fields.get('token')) : '';
  const name = fields.has('name') ? formatRedisScalar(fields.get('name')) : '';
  const type = fields.has('type') ? formatRedisScalar(fields.get('type')) : '';
  const optional = Boolean(fields.get('optional'));
  const multiple = Boolean(fields.get('multiple'));

  let body = '';
  if (type === 'oneof' || type === 'block') {
    const nested = fields.get('arguments');
    if (Array.isArray(nested)) {
      const sep = type === 'oneof' ? ' | ' : ' ';
      body = nested.map(formatArgSpec).filter(Boolean).join(sep);
    }
  } else if (type === 'pure-token') {
    body = token || name;
  } else if (token && name) {
    body = `${token} ${name}`;
  } else {
    body = token || name;
  }

  if (!body) return '';
  if (multiple) body = `${body} [${body} ...]`;
  return optional ? `[${body}]` : body;
}

function formatDocFromMap(displayName: string, rawDoc: unknown): RedisCommandDoc | null {
  const fields = new Map(asEntries(rawDoc));
  if (fields.size === 0) return null;
  const summary = fields.has('summary') ? formatRedisScalar(fields.get('summary')) : '';
  const group = fields.has('group') ? formatRedisScalar(fields.get('group')) : 'generic';
  const since = fields.has('since') ? formatRedisScalar(fields.get('since')) : undefined;
  const complexity = fields.has('complexity')
    ? formatRedisScalar(fields.get('complexity'))
    : undefined;

  const rawArgs = fields.get('arguments');
  const argParts = Array.isArray(rawArgs) ? rawArgs.map(formatArgSpec).filter(Boolean) : [];
  const syntax = argParts.length > 0 ? `${displayName} ${argParts.join(' ')}` : displayName;

  return {
    name: displayName,
    summary,
    syntax,
    group,
    ...(since ? { since } : {}),
    ...(complexity ? { complexity } : {})
  };
}

/**
 * Parses a `COMMAND DOCS` reply (RESP2 flat pair arrays or RESP3 Maps) into `RedisCommandDoc[]`,
 * expanding nested `subcommands` as `CONTAINER SUBCOMMAND`.
 */
export function parseCommandDocsReply(reply: unknown): RedisCommandDoc[] {
  const docs: RedisCommandDoc[] = [];
  for (const [rawName, rawDoc] of asEntries(reply)) {
    const displayName = rawName.replace(/\|/g, ' ').trim().toUpperCase();
    if (!displayName) continue;
    const doc = formatDocFromMap(displayName, rawDoc);
    if (doc) docs.push(doc);

    const fields = new Map(asEntries(rawDoc));
    const subcommands = fields.get('subcommands');
    if (subcommands) {
      for (const [subName, subDoc] of asEntries(subcommands)) {
        const subDisplay = subName.replace(/\|/g, ' ').trim().toUpperCase();
        if (!subDisplay) continue;
        const parsedSub = formatDocFromMap(subDisplay, subDoc);
        if (parsedSub) docs.push(parsedSub);
      }
    }
  }
  return docs;
}

/** Merges server-provided `COMMAND DOCS` over the static fallback catalog (keyed by uppercase name). */
export function mergeCommandDocs(
  serverDocs: readonly RedisCommandDoc[],
  fallbackDocs: readonly RedisCommandDoc[] = STATIC_REDIS_COMMAND_DOCS
): Map<string, RedisCommandDoc> {
  const merged = new Map<string, RedisCommandDoc>();
  for (const doc of fallbackDocs) {
    merged.set(doc.name.toUpperCase(), doc);
  }
  for (const doc of serverDocs) {
    merged.set(doc.name.toUpperCase(), doc);
  }
  return merged;
}
