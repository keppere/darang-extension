// ──────────────────────────────────────────────
// redisCommandClassifier.ts — Command risk, read-only guard, console-disallowed check
// and confirmation copy.
//
// Classification is by `command|subcommand`, using `COMMAND INFO` flags (with static catalog
// fallback) plus D5's curated read-only admin allowlist and destructive confirmation list.
// ──────────────────────────────────────────────

import type { ReadOnlyGuardVerdict } from '@host/shared/dialects/core';
import {
  STATIC_REDIS_COMMAND_FLAGS,
  canonicalRedisCommandKey,
  type RedisCommandFlags
} from './redisCommandCatalog';
import { tokenizeRedisDocument } from './redisTokenizer';

export type RedisCommandRisk = 'read' | 'write' | 'destructive';

/** Commands refused in the command console to protect connection protocol/session state (D4). */
const CONSOLE_DISALLOWED_REASONS: Readonly<Record<string, string>> = {
  HELLO:
    'HELLO is managed by the connection (protocol is negotiated on connect) and cannot be run in the command console.',
  'CLIENT|REPLY':
    'CLIENT REPLY cannot be changed in the command console because it breaks protocol framing.',
  RESET: 'RESET is not allowed in the command console because it clears authentication and state.',
  QUIT: 'QUIT is not allowed in the command console; close the tab or disconnect the connection instead.',
  MONITOR:
    'MONITOR streams continuously and cannot run in the command console without blocking the connection.',
  AUTH: 'AUTH is not allowed in the command console; configure credentials in the connection dialog.',
  SUBSCRIBE:
    'SUBSCRIBE is not supported in the command console. Use the Pub/Sub tab to subscribe to channels.',
  PSUBSCRIBE:
    'PSUBSCRIBE is not supported in the command console. Use the Pub/Sub tab to subscribe to patterns.',
  SSUBSCRIBE:
    'SSUBSCRIBE is not supported in the command console. Use the Pub/Sub tab for sharded channels.'
};

/**
 * Curated read-only admin commands without a `readonly` flag in Redis/Valkey (D5).
 * Everything else without `readonly` (or with `write`), and every unknown command, is refused
 * on a read-only connection.
 */
export const REDIS_READ_ONLY_ALLOWLIST: ReadonlySet<string> = new Set([
  'INFO',
  'PING',
  'ECHO',
  'TIME',
  'ROLE',
  'DBSIZE',
  'LASTSAVE',
  'SELECT',
  'EVAL_RO',
  'EVALSHA_RO',
  'FCALL_RO',
  'WAIT',
  'WAITAOF',
  'CONFIG|GET',
  'CLIENT|LIST',
  'CLIENT|INFO',
  'CLIENT|ID',
  'CLIENT|GETNAME',
  'CLIENT|GETREDIR',
  'SLOWLOG|GET',
  'SLOWLOG|LEN',
  'MEMORY|USAGE',
  'MEMORY|STATS',
  'MEMORY|DOCTOR',
  'MEMORY|MALLOC-STATS',
  'ACL|WHOAMI',
  'ACL|LIST',
  'ACL|USERS',
  'ACL|GETUSER',
  'ACL|CAT',
  'ACL|LOG',
  'ACL|DRYRUN',
  'OBJECT|ENCODING',
  'OBJECT|FREQ',
  'OBJECT|IDLETIME',
  'OBJECT|REFCOUNT',
  'OBJECT|HELP',
  'CLUSTER|INFO',
  'CLUSTER|NODES',
  'CLUSTER|SHARDS',
  'CLUSTER|SLOTS',
  'CLUSTER|KEYSLOT',
  'CLUSTER|MYID',
  'CLUSTER|MYSHARDID',
  'CLUSTER|REPLICAS',
  'CLUSTER|SLAVES',
  'CLUSTER|COUNTKEYSINSLOT',
  'CLUSTER|GETKEYSINSLOT',
  'CLUSTER|LINKS',
  'XINFO|STREAM',
  'XINFO|GROUPS',
  'XINFO|CONSUMERS',
  'COMMAND',
  'COMMAND|COUNT',
  'COMMAND|DOCS',
  'COMMAND|INFO',
  'COMMAND|LIST',
  'COMMAND|GETKEYS',
  'COMMAND|GETKEYSANDFLAGS',
  'FUNCTION|LIST',
  'FUNCTION|STATS',
  'FUNCTION|DUMP',
  'SCRIPT|EXISTS',
  'LATENCY|LATEST',
  'LATENCY|HISTORY',
  'LATENCY|GRAPH',
  'LATENCY|DOCTOR',
  'LATENCY|HISTOGRAM',
  'MODULE|LIST',
  'PUBSUB|CHANNELS',
  'PUBSUB|NUMSUB',
  'PUBSUB|NUMPAT',
  'PUBSUB|SHARDCHANNELS',
  'PUBSUB|SHARDNUMSUB',
  'SUBSCRIBE',
  'PSUBSCRIBE',
  'UNSUBSCRIBE',
  'PUNSUBSCRIBE',
  'SSUBSCRIBE',
  'SUNSUBSCRIBE'
]);

/** Curated confirmation list (D5): commands that require explicit user confirmation before running. */
export const REDIS_CONFIRM_COMMANDS: ReadonlySet<string> = new Set([
  'FLUSHALL',
  'FLUSHDB',
  'CONFIG|SET',
  'SHUTDOWN',
  'DEBUG',
  'CLIENT|KILL',
  'KEYS',
  'MODULE|LOAD',
  'MODULE|LOADEX',
  'REPLICAOF',
  'SLAVEOF',
  'FAILOVER',
  'CLUSTER|RESET',
  'SCRIPT|FLUSH',
  'FUNCTION|FLUSH',
  'ACL|SETUSER',
  'ACL|DELUSER'
]);

/** Commands that execute arbitrary server-side scripts/functions and are always refused in read-only mode. */
const SCRIPT_WRITE_COMMANDS = new Set(['EVAL', 'EVALSHA', 'FCALL']);

/** Transaction framing commands; allowed in read-only mode only if every command in the block is read-only. */
export const TRANSACTION_FRAME_COMMANDS: ReadonlySet<string> = new Set([
  'MULTI',
  'EXEC',
  'DISCARD',
  'WATCH',
  'UNWATCH'
]);

const DEFAULT_CONFIRM_REASON =
  'This command can permanently alter data, server state, or availability.';

/** Human-readable reasons for D5 confirm-list commands, shared by the worker guard and renderer dialogs. */
export const REDIS_CONFIRM_REASONS: Readonly<Record<string, string>> = {
  FLUSHALL: 'It will permanently delete EVERY key across ALL databases on this server.',
  FLUSHDB: 'It will permanently delete all keys in the currently selected database.',
  SHUTDOWN: 'It will stop the Redis/Valkey server process and disconnect all clients.',
  'CONFIG SET': 'It changes live server configuration parameters.',
  DEBUG: 'DEBUG commands can crash, hang, or corrupt the server and are unsafe in production.',
  'CLIENT KILL': 'It forcibly closes client connections on the server.',
  KEYS: 'KEYS scans the entire keyspace synchronously and can block the server on large databases. Consider SCAN or the key browser.',
  'MODULE LOAD': 'It loads a native dynamic library into the server process.',
  'MODULE LOADEX': 'It loads a native dynamic library into the server process.',
  REPLICAOF: 'It changes the replication topology and may wipe local data when syncing.',
  SLAVEOF: 'It changes the replication topology and may wipe local data when syncing.',
  FAILOVER: 'It initiates a replication failover on this server.',
  'CLUSTER RESET': 'It resets cluster state and slot ownership on the node.',
  'SCRIPT FLUSH': 'It removes all cached Lua scripts from the server.',
  'FUNCTION FLUSH': 'It deletes all registered Redis Functions from the server.',
  'ACL SETUSER': 'It modifies user credentials or permissions on the server.',
  'ACL DELUSER': 'It deletes ACL users and disconnects their active sessions.',
  EVAL: 'This Lua script does not declare `#!lua flags=no-writes` and may modify data or block the server.',
  EVALSHA:
    'This cached Lua script may modify data or block the server (use EVALSHA_RO for read-only scripts).',
  FCALL: 'This Redis Function may modify data (use FCALL_RO for read-only functions).'
};

/** Returns a human-readable confirmation reason for a command on D5's confirmation list. */
export function getRedisConfirmationReason(argsOrCommand: readonly string[] | string): string {
  if (typeof argsOrCommand === 'string') {
    const upper = argsOrCommand.trim().toUpperCase();
    const head = upper.split(' ')[0] ?? upper;
    return REDIS_CONFIRM_REASONS[upper] ?? REDIS_CONFIRM_REASONS[head] ?? DEFAULT_CONFIRM_REASON;
  }
  const display = canonicalRedisCommandKey(argsOrCommand).replace('|', ' ');
  const head = argsOrCommand[0]?.trim().toUpperCase() ?? '';
  return REDIS_CONFIRM_REASONS[display] ?? REDIS_CONFIRM_REASONS[head] ?? DEFAULT_CONFIRM_REASON;
}

/**
 * Checks whether a Lua script starts with a `#!lua` shebang declaring `no-writes`
 * (e.g. `#!lua flags=no-writes` or `#!lua flags=no-writes,allow-oom`).
 */
export function hasNoWritesShebang(script: string): boolean {
  const nlIdx = script.indexOf(String.fromCharCode(10));
  const rawFirst = nlIdx === -1 ? script : script.slice(0, nlIdx);
  const firstLine = rawFirst.trim();
  if (!/^#!lua\b/i.test(firstLine)) return false;
  const match = /\bflags=([^\s]+)/i.exec(firstLine);
  if (!match) return false;
  return match[1]
    .split(',')
    .map(f => f.trim().toLowerCase())
    .includes('no-writes');
}

/** Returns a refusal reason if the command is forbidden in the console (D4), or null if allowed. */
export function getConsoleDisallowedReason(args: readonly string[]): string | null {
  const key = canonicalRedisCommandKey(args);
  if (!key) return null;
  if (Object.hasOwn(CONSOLE_DISALLOWED_REASONS, key)) {
    return CONSOLE_DISALLOWED_REASONS[key];
  }
  const cmd = args[0]?.trim().toUpperCase() ?? '';
  if (Object.hasOwn(CONSOLE_DISALLOWED_REASONS, cmd)) {
    return CONSOLE_DISALLOWED_REASONS[cmd];
  }
  return null;
}

/** True when the command is on D5's curated confirmation list (including EVAL/FCALL without `no-writes` shebang). */
export function requiresRedisConfirmation(args: readonly string[]): boolean {
  const key = canonicalRedisCommandKey(args);
  if (!key) return false;
  const cmd = args[0]?.trim().toUpperCase() ?? '';

  if (cmd === 'DEBUG' || REDIS_CONFIRM_COMMANDS.has(key) || REDIS_CONFIRM_COMMANDS.has(cmd)) {
    return true;
  }

  if (cmd === 'EVAL') {
    const script = args[1] ?? '';
    return !hasNoWritesShebang(script);
  }

  if (cmd === 'EVALSHA' || cmd === 'FCALL') {
    return true;
  }

  return false;
}

function hasOptionArg(args: readonly string[], option: string, fromIndex: number): boolean {
  const upper = option.toUpperCase();
  for (let i = fromIndex; i < args.length; i++) {
    if (args[i]?.toUpperCase() === upper) return true;
  }
  return false;
}

/**
 * True when a single parsed command is permitted on a read-only connection (D5).
 * Checks `COMMAND INFO` flags (falling back to the static catalog) plus the read-only admin allowlist.
 * Unknown commands, commands without `readonly`, commands with `write`, and `EVAL`/`FCALL` are refused.
 */
export function isRedisCommandReadOnly(
  args: readonly string[],
  commandInfo?: ReadonlyMap<string, RedisCommandFlags>
): boolean {
  const key = canonicalRedisCommandKey(args);
  if (!key) return true;
  const cmd = args[0]?.trim().toUpperCase() ?? '';

  // EVAL / EVALSHA / FCALL are always refused on read-only connections (use EVAL_RO / FCALL_RO).
  if (SCRIPT_WRITE_COMMANDS.has(cmd)) return false;

  // Special argument-dependent write variants of otherwise read-like commands.
  if (key === 'ACL|LOG' && args[2]?.toUpperCase() === 'RESET') return false;
  if (cmd === 'SORT' && hasOptionArg(args, 'STORE', 2)) return false;
  if (
    (cmd === 'GEORADIUS' || cmd === 'GEORADIUSBYMEMBER') &&
    (hasOptionArg(args, 'STORE', 2) || hasOptionArg(args, 'STOREDIST', 2))
  ) {
    return false;
  }

  // Curated read-only admin allowlist (commands like INFO, PING, CONFIG|GET lack the `readonly` flag).
  if (REDIS_READ_ONLY_ALLOWLIST.has(key)) return true;

  // Look up server COMMAND INFO first, then static catalog.
  const info = commandInfo?.get(key) ?? STATIC_REDIS_COMMAND_FLAGS.get(key);
  if (!info) return false;

  return info.flags.has('readonly') && !info.flags.has('write');
}

/** Classifies a single parsed Redis command as `'read'`, `'write'`, or `'destructive'`. */
export function classifyRedisCommand(
  args: readonly string[],
  commandInfo?: ReadonlyMap<string, RedisCommandFlags>
): RedisCommandRisk {
  if (requiresRedisConfirmation(args)) return 'destructive';
  if (isRedisCommandReadOnly(args, commandInfo)) return 'read';
  return 'write';
}

/**
 * Classifies a raw Redis console document/block for the editor's risk/confirmation hooks.
 * Returns the highest risk across all commands in the text. KEYS asks because it can block the server, but it only
 * reads: a command that changes something is the one to name.
 */
export function assessRedisRisk(
  query: string,
  commandInfo?: ReadonlyMap<string, RedisCommandFlags>
): { risk: RedisCommandRisk; command?: string } {
  const commands = tokenizeRedisDocument(query);
  if (commands.length === 0) return { risk: 'read' };

  let risk: RedisCommandRisk = 'read';
  let command: string | undefined;

  for (const cmd of commands) {
    const head = cmd.args[0]?.toUpperCase() ?? '';
    if (TRANSACTION_FRAME_COMMANDS.has(head)) continue;
    const cmdRisk = classifyRedisCommand(cmd.args, commandInfo);
    if (cmdRisk === 'destructive') {
      command = canonicalRedisCommandKey(cmd.args).replace('|', ' ');
      if (command !== 'KEYS') return { risk: 'destructive', command };
      risk = 'destructive';
    }
    if (cmdRisk === 'write' && risk !== 'destructive') {
      risk = 'write';
      command ??= canonicalRedisCommandKey(cmd.args).replace('|', ' ');
    }
  }

  return { risk, ...(command ? { command } : {}) };
}

/**
 * Read-only guard verdict for `DialectCore.readOnlyGuard` and the worker.
 * Refuses any command in the block that is not permitted on a read-only connection.
 */
export function checkRedisReadOnlyQuery(
  query: string,
  commandInfo?: ReadonlyMap<string, RedisCommandFlags>
): ReadOnlyGuardVerdict {
  const commands = tokenizeRedisDocument(query);
  for (const cmd of commands) {
    const head = cmd.args[0]?.toUpperCase() ?? '';
    if (TRANSACTION_FRAME_COMMANDS.has(head)) continue;
    if (!isRedisCommandReadOnly(cmd.args, commandInfo)) {
      const display = canonicalRedisCommandKey(cmd.args).replace('|', ' ');
      return {
        allowed: false,
        reason: `Command "${display}" is not allowed on a read-only connection.`
      };
    }
  }
  return { allowed: true };
}
