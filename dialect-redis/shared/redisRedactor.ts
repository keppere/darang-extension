// ──────────────────────────────────────────────
// redisRedactor.ts — Secret redaction for Redis console commands.
//
// Blanks secret arguments by `command|subcommand` and position before history, logs,
// errors and assistant context:
// - AUTH [user] <password>
// - HELLO … AUTH <user> <password>
// - ACL SETUSER <user> … >pw | <pw | #hash | !hash
// - CONFIG SET requirepass|masterauth|… <value> (`isSecretConfigParam`)
// - MIGRATE … AUTH <password> | AUTH2 <user> <password>
// ──────────────────────────────────────────────

import { canonicalRedisCommandKey } from './redisCommandCatalog';
import { tokenizeRedisDocument, type RedisToken } from './redisTokenizer';

export const REDIS_REDACTED = '[REDACTED]';

const SECRET_CONFIG_PARAMS = new Set([
  'requirepass',
  'masterauth',
  'primaryauth',
  'tls-key-file-pass',
  'tls-client-key-file-pass',
  'sentinel-auth-pass'
]);

/** Whether a config parameter holds a password. A module names its own, so the usual endings count as well. */
export function isSecretConfigParam(name: string): boolean {
  const param = name.toLowerCase();
  return SECRET_CONFIG_PARAMS.has(param) || /(?:pass|passwd|password|secret)$/.test(param);
}

interface SecretPosition {
  readonly index: number;
  /** Optional prefix preserved before `[REDACTED]` (e.g. `>` in `ACL SETUSER bob >pw`). */
  readonly prefix?: string;
}

/** Identifies which argument indices of a single parsed Redis command carry secrets. */
export function findRedisSecretPositions(args: readonly string[]): SecretPosition[] {
  const key = canonicalRedisCommandKey(args);
  if (!key) return [];
  const positions: SecretPosition[] = [];

  if (key === 'AUTH') {
    if (args.length === 2) {
      positions.push({ index: 1 });
    } else if (args.length >= 3) {
      positions.push({ index: 2 });
    }
    return positions;
  }

  if (key === 'HELLO') {
    // HELLO [protover [AUTH username password] [SETNAME clientname]]
    for (let i = 2; i < args.length; i++) {
      if (args[i]?.toUpperCase() === 'AUTH' && i + 2 < args.length) {
        positions.push({ index: i + 2 });
        i += 2;
      }
    }
    return positions;
  }

  if (key === 'ACL|SETUSER') {
    // ACL SETUSER username [rule ...] — `>pw`, `<pw`, `#hash`, `!hash`
    for (let i = 3; i < args.length; i++) {
      const rule = args[i] ?? '';
      const prefix = rule[0];
      if (
        (prefix === '>' || prefix === '<' || prefix === '#' || prefix === '!') &&
        rule.length > 1
      ) {
        positions.push({ index: i, prefix });
      }
    }
    return positions;
  }

  if (key === 'CONFIG|SET') {
    // CONFIG SET param value [param value ...]
    for (let i = 2; i + 1 < args.length; i += 2) {
      if (isSecretConfigParam(args[i] ?? '')) {
        positions.push({ index: i + 1 });
      }
    }
    return positions;
  }

  if (key === 'MIGRATE') {
    // MIGRATE host port key|"" destination-db timeout [COPY] [REPLACE] [AUTH pw] [AUTH2 user pw] [KEYS ...]
    for (let i = 6; i < args.length; i++) {
      const upper = args[i]?.toUpperCase();
      if (upper === 'KEYS') break;
      if (upper === 'AUTH' && i + 1 < args.length) {
        positions.push({ index: i + 1 });
        i += 1;
      } else if (upper === 'AUTH2' && i + 2 < args.length) {
        positions.push({ index: i + 2 });
        i += 2;
      }
    }
    return positions;
  }

  return positions;
}

/** Returns a copy of `args` with secret argument values blanked to `[REDACTED]`. */
export function redactRedisArgs(args: readonly string[]): string[] {
  const positions = findRedisSecretPositions(args);
  if (positions.length === 0) return [...args];
  const out = [...args];
  for (const pos of positions) {
    out[pos.index] = `${pos.prefix ?? ''}${REDIS_REDACTED}`;
  }
  return out;
}

/** Extracts the raw secret substrings present in a command text so error messages can be scrubbed. */
export function extractRedisSecrets(text: string): string[] {
  const commands = tokenizeRedisDocument(text);
  const secrets = new Set<string>();
  for (const cmd of commands) {
    for (const pos of findRedisSecretPositions(cmd.args)) {
      const rawArg = cmd.args[pos.index] ?? '';
      const secretValue = pos.prefix ? rawArg.slice(pos.prefix.length) : rawArg;
      if (secretValue.length > 0) {
        secrets.add(secretValue);
      }
    }
  }
  return Array.from(secrets);
}

/** Replaces any secret values found in `message` with `[REDACTED]`. */
export function redactSecretsFromMessage(message: string, secrets: readonly string[]): string {
  if (secrets.length === 0 || !message) return message;
  // Longest first so shorter substrings do not partially corrupt longer secrets.
  const ordered = [...secrets].sort((a, b) => b.length - a.length);
  let out = message;
  for (const secret of ordered) {
    if (secret.length > 0 && out.includes(secret)) {
      out = out.split(secret).join(REDIS_REDACTED);
    }
  }
  return out;
}

/**
 * Redacts secret arguments in a Redis console command document while preserving surrounding
 * comments, formatting and non-secret commands.
 */
export function redactRedisCommandText(text: string): string {
  const commands = tokenizeRedisDocument(text);
  if (commands.length === 0) return text;

  const edits: Array<{ start: number; end: number; replacement: string }> = [];
  for (const cmd of commands) {
    for (const pos of findRedisSecretPositions(cmd.args)) {
      const tok: RedisToken | undefined = cmd.tokens[pos.index];
      if (!tok) continue;
      edits.push({
        start: tok.startOffset,
        end: tok.endOffset,
        replacement: `${pos.prefix ?? ''}${REDIS_REDACTED}`
      });
    }
  }

  if (edits.length === 0) return text;
  edits.sort((a, b) => a.start - b.start);

  let result = '';
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    result += text.slice(cursor, edit.start) + edit.replacement;
    cursor = edit.end;
  }
  result += text.slice(cursor);
  return result;
}
