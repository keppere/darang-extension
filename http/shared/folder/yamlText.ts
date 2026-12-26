import {
  Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  Scalar
} from 'yaml';
import { isRecord } from '@shared/utils/guards';
import { prescanYaml } from '@ext/http/shared/transfer/openApiYamlScan';

export type JsonRecord = Record<string, unknown>;
export type YamlResult = { ok: true; record: JsonRecord } | { ok: false; problem: string };

/** The keys of every object, in the order they are written. Others come after them, by name. */
const KEY_ORDER = [
  'type',
  'layout',
  'version',
  'kind',
  'id',
  'name',
  'order',
  'enabled',
  'method',
  'url',
  'params',
  'headers',
  'auth',
  'body',
  'socket',
  'protocols',
  'messages',
  'settings',
  'variables',
  'request',
  'environment',
  'environmentId',
  'values',
  'checks',
  'captures',
  'scripts',
  'before',
  'after',
  'examples',
  'docs',
  'variable',
  'path',
  'connectionId',
  'database',
  'query',
  'measure',
  'operator',
  'expected',
  'waitMs',
  'status',
  'statusText',
  'contentType',
  'value',
  'description',
  'text',
  'markdown'
];
const RANK = new Map(KEY_ORDER.map((key, index) => [key, index]));

const rankOf = (key: string): number => RANK.get(key) ?? KEY_ORDER.length;

function byKey(a: string, b: string): number {
  return rankOf(a) - rankOf(b) || (a < b ? -1 : 1);
}

/** Characters that a block of text loses, or that an editor could: they are written as escapes. */
const NEEDS_ESCAPES =
  // eslint-disable-next-line no-control-regex -- control characters are what it looks for
  /[\0-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff\p{Cs}]/u;

/** Spaces alone on a line before the first text: a reader would take them for the indentation of the block. */
const STARTS_BLANK = /^\n*[ \t]+(?:\n|$)/;

/** Plain only where no reader could take it for something else, or for a marker of Git's. */
function keyScalar(key: string): Scalar {
  const scalar = new Scalar(key);
  if (!/^[A-Za-z][\w-]*$/.test(key)) scalar.type = Scalar.QUOTE_DOUBLE;
  return scalar;
}

function prepare(value: unknown): unknown {
  if (typeof value === 'string') {
    const scalar = new Scalar(value);
    if (NEEDS_ESCAPES.test(value) || STARTS_BLANK.test(value)) scalar.type = Scalar.QUOTE_DOUBLE;
    else if (value.includes('\n')) scalar.type = Scalar.BLOCK_LITERAL;
    return scalar;
  }
  if (Array.isArray(value)) return value.map(prepare);
  if (!isRecord(value)) return value;
  return new Map(
    Object.keys(value)
      .sort(byKey)
      .map(key => [keyScalar(key), prepare(value[key])])
  );
}

/** Always the same text for the same record. */
export function writeYaml(record: JsonRecord): string {
  const text = new Document(prepare(record), { aliasDuplicateObjects: false }).toString({
    lineWidth: 0,
    // Spread over lines, a space alone between two line ends is not read back.
    doubleQuotedMinMultiLineLength: Number.MAX_SAFE_INTEGER
  });
  // They are only in quoted texts, where the library leaves them as they are, out of sight.
  return text.replace(
    /[\x7f-\x9f\u2028\u2029\ufeff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

const CONFLICT_MARKER = /(?:^|\n)(?:<{7}|={7}|>{7}|\|{7})(?=[ \n]|$)/;

/** Text within a file is indented, so a marker at the start of a line is Git's. */
function conflictLine(text: string): number | undefined {
  const found = CONFLICT_MARKER.exec(text);
  // What was found begins with the end of the line before.
  return found ? text.slice(0, found.index + 1).split('\n').length : undefined;
}

class NotReadable extends Error {
  constructor(
    problem: string,
    readonly offset?: number
  ) {
    super(problem);
  }
}

function keyOf(node: unknown): string {
  if (isScalar(node) && node.tag === undefined) {
    const { value, source } = node;
    if (typeof value === 'string') return value;
    if (value !== null && source !== undefined) return source;
  }
  throw new NotReadable('has a key that is not a plain name');
}

/** A number that would be written differently, such as `1.10`, was meant as text. */
function scalarOf({ value, source }: Scalar): unknown {
  if (typeof value !== 'number') return value;
  return source === undefined || JSON.stringify(value) === source ? value : source;
}

function toJson(node: unknown): unknown {
  if (node === null || node === undefined) return null;
  if (isAlias(node)) {
    throw new NotReadable('uses a YAML alias, which is not supported', node.range?.[0]);
  }
  if (!isScalar(node) && !isMap(node) && !isSeq(node)) return null;
  if (node.tag !== undefined) {
    throw new NotReadable('uses a YAML tag, which is not supported', node.range?.[0]);
  }
  if (isScalar(node)) return scalarOf(node);
  if (isSeq(node)) return node.items.map(toJson);
  const record: JsonRecord = {};
  for (const { key, value } of node.items) {
    const name = keyOf(key);
    const offset = isScalar(key) ? key.range?.[0] : undefined;
    if (Object.hasOwn(record, name)) throw new NotReadable(`has "${name}" twice`, offset);
    if (name === '__proto__') throw new NotReadable(`has the key "${name}"`, offset);
    record[name] = toJson(value);
  }
  return record;
}

/** Reads one file that anyone may have written. A problem goes on after the name of the file. */
export function readYaml(fileText: string): YamlResult {
  // Git can check files out with the line ends of Windows. Those within a value are written as escapes.
  const text = fileText.replace(/^\ufeff/, '').replaceAll('\r\n', '\n');
  const marker = conflictLine(text);
  if (marker !== undefined) {
    return {
      ok: false,
      problem: `has a merge conflict marker in line ${marker}. Resolve the conflict in Git first`
    };
  }
  if (prescanYaml(text) !== undefined) {
    return { ok: false, problem: 'is nested too deeply, is too large, or holds several documents' };
  }
  const lineCounter = new LineCounter();
  const at = (offset: number | undefined): string =>
    offset === undefined ? '' : ` (line ${lineCounter.linePos(offset).line})`;
  try {
    const document = parseDocument(text, {
      schema: 'core',
      merge: false,
      resolveKnownTags: false,
      // It compares every key with every other one; `toJson` looks for doubles.
      uniqueKeys: false,
      logLevel: 'silent',
      prettyErrors: false,
      lineCounter
    });
    const [error] = document.errors;
    if (error) return { ok: false, problem: `is not valid YAML${at(error.pos[0])}` };
    const record = toJson(document.contents);
    return isRecord(record)
      ? { ok: true, record }
      : { ok: false, problem: 'does not hold a list of names and values' };
  } catch (err) {
    if (err instanceof NotReadable) return { ok: false, problem: err.message + at(err.offset) };
    // The parser goes down as deep as the text does.
    if (err instanceof RangeError) return { ok: false, problem: 'is nested too deeply' };
    throw err;
  }
}
