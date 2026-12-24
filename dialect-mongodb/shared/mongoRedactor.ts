// ──────────────────────────────────────────────
// mongoRedactor.ts: a query's text without its credentials, for history, logs and the assistant. It must work on text
// that our own parser refuses (`db.createUser(…)`) or that is no valid syntax at all, since that is logged as well.
// ──────────────────────────────────────────────

import { parse, type CallExpression, type Comment, type Node, type ObjectExpression } from 'acorn';
import { isRecord } from '@shared/utils/guards';
import { MAX_SCRIPT_BYTES } from './mongoScript';
import { ACORN_OPTIONS } from './mongoScript/parseMongoScript';

export const MONGO_REDACTED = '[REDACTED]';

/** Shell methods and server commands that carry a credential, or the servers of a shard, in lower case. */
const SECRET_CALLS: ReadonlySet<string> = new Set([
  'createuser',
  'updateuser',
  'changeuserpassword',
  'auth',
  'authenticate',
  'saslstart',
  'saslcontinue',
  'setparameter',
  'addshard'
]);

const SECRET_FIELDS: ReadonlySet<string> = new Set([
  'pwd',
  'password',
  'passwd',
  'payload',
  'key',
  'nonce',
  'credentials',
  'speculativeauthenticate',
  'addshard'
]);

/** A URI up to the quote or blank that ends it: a password may hold a raw `/`, which a host may not. */
const URI_RE = /(mongodb(?:\+srv)?:\/\/)([^\s"'`]*)/gi;
const URI_SECRET_OPTION_RE = /([?&](?:\w*(?:password|passwd|pwd)|authMechanismProperties)=)[^&]*/gi;

export function redactMongoUris(text: string): string {
  return text.replace(URI_RE, (_uri, scheme: string, rest: string) => {
    // The password ends at the last `@`.
    const host = rest.lastIndexOf('@');
    const login = host < 0 ? '' : MONGO_REDACTED;
    const place = rest.slice(Math.max(host, 0));
    return `${scheme}${login}${place.replace(URI_SECRET_OPTION_RE, `$1${MONGO_REDACTED}`)}`;
  });
}

export function redactMongoQuery(text: string): string {
  return redactMongoUris(mentionsSecretCall(text) ? redactCalls(text) : text);
}

const SECRET_CALL_RE = new RegExp(`\\b(?:${[...SECRET_CALLS].join('|')})\\b`, 'i');

/** An escape in a name (`"create\u0055ser"`) hides it from a search, never from the server. */
function mentionsSecretCall(text: string): boolean {
  return SECRET_CALL_RE.test(text) || /\\[ux]/.test(text);
}

interface TextRange {
  readonly start: number;
  readonly end: number;
}

function redactCalls(text: string): string {
  const comments: Comment[] = [];
  let program: Node | undefined;
  try {
    if (text.length <= MAX_SCRIPT_BYTES) {
      program = parse(text, { ...ACORN_OPTIONS, onComment: comments });
    }
  } catch {
    // Not JavaScript, or nested too deeply: the blunt way below.
  }
  if (!program) return beforeSecrets(text);
  const secrets = secretRanges(program);
  // A secret that comes from a variable is written somewhere else, so no string is kept.
  const hidden = secrets.some(hasName) ? stringsIn(program) : secrets;
  const isSecretComment = ({ value }: Comment) => mentionsSecretCall(value);
  return withoutRanges(text, hidden, comments.filter(isSecretComment));
}

/**
 * Nothing says which part of such a text is the password, and an apostrophe in a comment can make the text between two
 * strings look like one. So it ends at its first quote or at the first call that carries a secret.
 */
function beforeSecrets(text: string): string {
  const call = SECRET_CALL_RE.exec(text);
  const ends = [text.search(/["'`\\]/), call ? call.index + call[0].length : -1];
  const end = Math.min(...ends.filter(at => at >= 0));
  return `${text.slice(0, end)} ${MONGO_REDACTED}`;
}

function withoutRanges(
  text: string,
  values: readonly TextRange[],
  comments: readonly TextRange[]
): string {
  const ranges = [
    ...values.map(({ start, end }) => ({ start, end, shown: `"${MONGO_REDACTED}"` })),
    ...comments.map(({ start, end }) => ({ start, end, shown: `/* ${MONGO_REDACTED} */` }))
  ].sort((a, b) => a.start - b.start);
  let result = '';
  let at = 0;
  for (const { start, end, shown } of ranges) {
    if (start < at) continue;
    result += text.slice(at, start) + shown;
    at = end;
  }
  return result + text.slice(at);
}

// ── The walk ──

/** Every node below this one and itself. A loop, and no spread: a text can hold a hundred thousand of them. */
function* nodesIn(root: Node): Generator<Node> {
  const pending: Node[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    yield node;
    for (const child of childNodes(node)) pending.push(child);
  }
}

function childNodes(node: Node): Node[] {
  return Object.values(node)
    .flatMap((child: unknown) => (Array.isArray(child) ? child : [child]))
    .filter(isNode);
}

function isNode(value: unknown): value is Node {
  return isRecord(value) && typeof value.type === 'string' && typeof value.start === 'number';
}

function secretRanges(program: Node): Node[] {
  const found: Node[] = [];
  for (const node of nodesIn(program)) {
    const secrets =
      node.type === 'CallExpression'
        ? secretArguments(node as CallExpression)
        : node.type === 'ObjectExpression'
          ? secretsOfCommand(node as ObjectExpression)
          : [];
    for (const secret of secrets) found.push(secret);
  }
  return found;
}

function hasName(secret: Node): boolean {
  for (const node of nodesIn(secret)) if (node.type === 'Identifier') return true;
  return false;
}

function stringsIn(program: Node): Node[] {
  return [...nodesIn(program)].filter(
    node =>
      node.type === 'TemplateLiteral' ||
      (node.type === 'Literal' && typeof (node as Node & { value?: unknown }).value === 'string')
  );
}

/** `db.auth("bob", "s3cret")`, `db.changeUserPassword("bob", "s3cret")`, `db.createUser({ pwd: "s3cret" })`. */
function secretArguments({ callee, arguments: args }: CallExpression): Node[] {
  const written =
    callee.type === 'Identifier'
      ? callee.name
      : callee.type === 'MemberExpression'
        ? nameOf(callee.property)
        : undefined;
  const name = written?.toLowerCase();
  if (!name || !SECRET_CALLS.has(name)) return [];
  return args.flatMap((arg, at): Node[] => {
    if (arg.type === 'ObjectExpression') return secretFields(arg);
    // The first one is the name of the user, when it is a text.
    return at > 0 || arg.type !== 'Literal' || name === 'addshard' ? [arg] : [];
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
    // `{ ...login }`
    if (node.type === 'SpreadElement') {
      found.push(node);
      continue;
    }
    for (const child of childNodes(node)) pending.push(child);
  }
  return found;
}

/** A property name written as a word or in quotes. */
function nameOf(node: Node): string | undefined {
  if (node.type === 'Identifier') return (node as Node & { name: string }).name;
  const { value } = node as Node & { value?: unknown };
  return node.type === 'Literal' && typeof value === 'string' ? value : undefined;
}
