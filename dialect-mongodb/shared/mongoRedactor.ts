// ──────────────────────────────────────────────
// mongoRedactor.ts: a query's text without its credentials, for history, logs and the assistant. It must work on text
// that our own parser refuses (`db.createUser(…)`) or that is no valid syntax at all, since that is logged as well.
// ──────────────────────────────────────────────

import { parse, type CallExpression, type Node, type ObjectExpression } from 'acorn';
import { isRecord } from '@shared/utils/guards';
import { MAX_SCRIPT_BYTES } from './mongoScript';

export const MONGO_REDACTED = '[REDACTED]';

/** Shell methods and server commands that carry a credential, in lower case. */
const SECRET_CALLS: ReadonlySet<string> = new Set([
  'createuser',
  'updateuser',
  'changeuserpassword',
  'auth',
  'authenticate',
  'saslstart',
  'saslcontinue',
  'setparameter'
]);

const SECRET_FIELDS: ReadonlySet<string> = new Set([
  'pwd',
  'password',
  'passwd',
  'payload',
  'key',
  'nonce',
  'credentials',
  'speculativeauthenticate'
]);

/** `mongodb://user:password@host`: the password ends at the last `@` before the host. */
const URI_LOGIN_RE = /(mongodb(?:\+srv)?:\/\/)[^\s"'`/]*@/gi;
const STRING_RE =
  /"(?:[^"\\]|\\[\s\S])*(?:"|$)|'(?:[^'\\]|\\[\s\S])*(?:'|$)|`(?:[^`\\]|\\[\s\S])*(?:`|$)/g;

export function redactMongoUris(text: string): string {
  return text.replace(URI_LOGIN_RE, `$1${MONGO_REDACTED}@`);
}

export function redactMongoQuery(text: string): string {
  return redactMongoUris(mentionsSecretCall(text) ? redactCalls(text) : text);
}

const SECRET_CALL_RE = new RegExp(`\\b(?:${[...SECRET_CALLS].join('|')})\\b`, 'i');

/** An escape in a name (`"create\u0055ser"`) hides it from a search, never from the server. */
function mentionsSecretCall(text: string): boolean {
  return SECRET_CALL_RE.test(text) || /\\[ux]/.test(text);
}

function redactCalls(text: string): string {
  let program: Node | undefined;
  try {
    if (text.length <= MAX_SCRIPT_BYTES) {
      program = parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: false });
    }
  } catch {
    // Not JavaScript, or nested too deeply: the blunt way below.
  }
  // Nothing says which string is the password, so none is kept.
  if (!program) return text.replace(STRING_RE, `"${MONGO_REDACTED}"`);
  const ranges = secretRanges(program).sort((a, b) => a.start - b.start);
  let result = '';
  let at = 0;
  for (const { start, end } of ranges) {
    if (start < at) continue;
    result += `${text.slice(at, start)}"${MONGO_REDACTED}"`;
    at = end;
  }
  return result + text.slice(at);
}

// ── The walk ──

function secretRanges(program: Node): Node[] {
  const found: Node[] = [];
  const pending: Node[] = [program];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'CallExpression') found.push(...secretArguments(node as CallExpression));
    if (node.type === 'ObjectExpression') found.push(...secretsOfCommand(node as ObjectExpression));
    pending.push(...childNodes(node));
  }
  return found;
}

function childNodes(node: Node): Node[] {
  return Object.values(node)
    .flatMap((child: unknown) => (Array.isArray(child) ? child : [child]))
    .filter(isNode);
}

function isNode(value: unknown): value is Node {
  return isRecord(value) && typeof value.type === 'string' && typeof value.start === 'number';
}

/** `db.auth("bob", "s3cret")`, `db.changeUserPassword("bob", "s3cret")`, `db.createUser({ pwd: "s3cret" })`. */
function secretArguments({ callee, arguments: args }: CallExpression): Node[] {
  const name =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression'
        ? nameOf(callee.property)
        : undefined;
  if (!name || !SECRET_CALLS.has(name.toLowerCase())) return [];
  return args.flatMap((arg, at): Node[] => {
    if (arg.type === 'ObjectExpression') return secretFields(arg);
    return at > 0 ? [arg] : [];
  });
}

/** `{ createUser: "bob", pwd: "s3cret" }`, wherever it stands: also inside `explain` or an array. */
function secretsOfCommand(object: ObjectExpression): Node[] {
  const names = object.properties.map(property =>
    property.type === 'Property' ? nameOf(property.key)?.toLowerCase() : undefined
  );
  if (names.includes('setparameter')) {
    // Any parameter may be a password; only the command itself is kept.
    return object.properties.flatMap((property, at): Node[] =>
      property.type === 'Property' && names[at] !== 'setparameter' ? [property.value] : []
    );
  }
  return names.some(name => name && SECRET_CALLS.has(name)) ? secretFields(object) : [];
}

function secretFields(object: ObjectExpression): Node[] {
  const found: Node[] = [];
  const pending: Node[] = [object];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.type === 'Property') {
      const { key, value } = node as unknown as { key: Node; value: Node };
      if (SECRET_FIELDS.has(nameOf(key)?.toLowerCase() ?? '')) {
        found.push(value);
        continue;
      }
    }
    pending.push(...childNodes(node));
  }
  return found;
}

/** A property name written as a word or in quotes. */
function nameOf(node: Node): string | undefined {
  if (node.type === 'Identifier') return (node as Node & { name: string }).name;
  const { value } = node as Node & { value?: unknown };
  return node.type === 'Literal' && typeof value === 'string' ? value : undefined;
}
