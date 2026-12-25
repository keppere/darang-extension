// ──────────────────────────────────────────────
// pipelineCode.ts: a pipeline as code to paste: for mongosh, the Node driver and PyMongo. Every value keeps its BSON type.
// ──────────────────────────────────────────────

import { isoDateText } from './mongoScalars';
import type { MongoArray, MongoEntry, MongoObject, MongoValue } from './mongoValue';

export type PipelineLanguage = 'mongosh' | 'node' | 'python';

export interface PipelineSource {
  readonly database: string;
  readonly collection: string;
  /** Shell syntax, with the user's comments. */
  readonly text: string;
  /** The stages that are turned on. */
  readonly pipeline: MongoArray;
}

export function pipelineCode(language: PipelineLanguage, source: PipelineSource): string {
  const { database, collection, text, pipeline } = source;
  switch (language) {
    case 'mongosh':
      return `db.getCollection(${quoted(collection)}).aggregate(${text});`;
    case 'node': {
      const imports = new Set(['MongoClient']);
      const code = literal(pipeline, nodeSyntax(imports));
      return [
        `import { ${[...imports].join(', ')} } from 'mongodb';`,
        '',
        "const client = new MongoClient('mongodb://localhost:27017');",
        `const pipeline = ${code};`,
        '',
        'const documents = await client',
        `  .db(${quoted(database)})`,
        `  .collection(${quoted(collection)})`,
        '  .aggregate(pipeline)',
        '  .toArray();'
      ].join('\n');
    }
    case 'python': {
      const imports = new Set(['from pymongo import MongoClient']);
      const code = literal(pipeline, pythonSyntax(imports));
      return [
        ...[...imports].sort(),
        '',
        'client = MongoClient("mongodb://localhost:27017")',
        `pipeline = ${code}`,
        '',
        `documents = list(client[${quoted(database)}][${quoted(collection)}].aggregate(pipeline))`
      ].join('\n');
    }
    default:
      return language satisfies never;
  }
}

// ── Layout ──

const MAX_LINE = 80;

interface Syntax {
  readonly indent: string;
  key(key: string): string;
  scalar(value: MongoValue, write: (value: MongoValue) => string): string;
  /** Another way to write an object whose keys the language would not keep in order. */
  ordered?(object: MongoObject, write: (value: MongoValue) => string): string | undefined;
}

function literal(value: MongoValue, syntax: Syntax, margin = ''): string {
  const inner = margin + syntax.indent;
  const write = (child: MongoValue) => literal(child, syntax, inner);
  if (value.kind === 'array') {
    return brackets('[', ']', value.items.map(write), margin, inner);
  }
  if (value.kind !== 'object') return syntax.scalar(value, write);
  const ordered = syntax.ordered?.(value, write);
  if (ordered !== undefined) return ordered;
  const entries = value.entries.map(([key, child]) => `${syntax.key(key)}: ${write(child)}`);
  return brackets('{', '}', entries, margin, inner);
}

function brackets(
  open: string,
  close: string,
  parts: readonly string[],
  margin: string,
  inner: string
): string {
  if (parts.length === 0) return open + close;
  const space = open === '{' ? ' ' : '';
  const line = `${open}${space}${parts.join(', ')}${space}${close}`;
  if (inner.length + line.length <= MAX_LINE && !line.includes('\n')) return line;
  return `${open}\n${parts.map(part => inner + part).join(',\n')}\n${margin}${close}`;
}

/** A JSON string is one in JavaScript and Python too. */
const quoted = (text: string) => JSON.stringify(text);

// ── Node ──

const NAME_RE = /^[A-Za-z_$][\w$]*$/;
/** JavaScript moves these keys to the front. */
const INDEX_KEY_RE = /^(?:0|[1-9]\d{0,9})$/;

function nodeSyntax(imports: Set<string>): Syntax {
  const make = (type: string, args: string) => {
    imports.add(type);
    return `new ${type}(${args})`;
  };
  const from = (type: string, text: string) => {
    imports.add(type);
    return `${type}.fromString(${quoted(text)})`;
  };
  const isPlainKey = ([key]: MongoEntry) => !INDEX_KEY_RE.test(key) && key !== '__proto__';
  return {
    indent: '  ',
    key: key => (NAME_RE.test(key) ? key : quoted(key)),
    ordered: ({ entries }, write) =>
      entries.every(isPlainKey)
        ? undefined
        : `new Map([${entries.map(([key, child]) => `[${quoted(key)}, ${write(child)}]`).join(', ')}])`,
    scalar(value, write) {
      switch (value.kind) {
        case 'object':
        case 'array':
          return write(value);
        case 'string':
          return quoted(value.value);
        case 'bool':
        case 'int':
          return 'text' in value ? value.text : String(value.value);
        case 'null':
        case 'undefined':
          return 'null';
        case 'long':
          return from('Long', value.text);
        // The driver sends a whole JavaScript number as an integer.
        case 'double':
          return Number.isInteger(Number(value.text)) ? make('Double', value.text) : value.text;
        case 'decimal':
          return from('Decimal128', value.text);
        case 'date':
          return `new Date(${dateArgument(value.ms)})`;
        case 'objectId':
          return make('ObjectId', quoted(value.hex));
        case 'binary':
          return make('Binary', `Buffer.from(${quoted(value.base64)}, 'base64'), ${value.subtype}`);
        case 'regex':
          return make('BSONRegExp', `${quoted(value.pattern)}, ${quoted(value.options)}`);
        case 'timestamp':
          return make('Timestamp', `{ t: ${value.seconds}, i: ${value.increment} }`);
        case 'code': {
          const scope = value.scope ? `, ${write(value.scope)}` : '';
          return make('Code', quoted(value.code) + scope);
        }
        case 'symbol':
          return make('BSONSymbol', quoted(value.value));
        case 'minKey':
          return make('MinKey', '');
        case 'maxKey':
          return make('MaxKey', '');
        case 'dbPointer':
          return make(
            'DBRef',
            `${quoted(value.namespace)}, ${make('ObjectId', quoted(value.hex))}`
          );
        default:
          return value satisfies never;
      }
    }
  };
}

function dateArgument(ms: string): string {
  const iso = isoDateText(ms);
  return iso === undefined ? ms : quoted(iso);
}

// ── Python ──

function pythonSyntax(imports: Set<string>): Syntax {
  const make = (module: string, name: string, args: string) => {
    imports.add(`from ${module} import ${name}`);
    return `${name}(${args})`;
  };
  return {
    indent: '    ',
    key: quoted,
    scalar(value, write) {
      switch (value.kind) {
        case 'object':
        case 'array':
          return write(value);
        case 'string':
          return quoted(value.value);
        case 'bool':
          return value.value ? 'True' : 'False';
        case 'null':
        case 'undefined':
          return 'None';
        case 'int':
          return value.text;
        case 'long':
          return make('bson.int64', 'Int64', value.text);
        case 'double':
          return pythonFloat(value.text);
        case 'decimal':
          return make('bson.decimal128', 'Decimal128', quoted(value.text));
        // Python's own dates end with the year 9999, and this one takes every BSON date.
        case 'date':
          return make('bson.datetime_ms', 'DatetimeMS', value.ms);
        case 'objectId':
          return make('bson', 'ObjectId', quoted(value.hex));
        case 'binary': {
          imports.add('import base64');
          const bytes = `base64.b64decode(${quoted(value.base64)})`;
          return make('bson.binary', 'Binary', `${bytes}, ${value.subtype}`);
        }
        case 'regex':
          return make('bson.regex', 'Regex', `${quoted(value.pattern)}, ${quoted(value.options)}`);
        case 'timestamp':
          return make('bson.timestamp', 'Timestamp', `${value.seconds}, ${value.increment}`);
        case 'code': {
          const scope = value.scope ? `, ${write(value.scope)}` : '';
          return make('bson.code', 'Code', quoted(value.code) + scope);
        }
        case 'symbol':
          return quoted(value.value);
        case 'minKey':
          return make('bson.min_key', 'MinKey', '');
        case 'maxKey':
          return make('bson.max_key', 'MaxKey', '');
        case 'dbPointer': {
          const id = make('bson', 'ObjectId', quoted(value.hex));
          return make('bson.dbref', 'DBRef', `${quoted(value.namespace)}, ${id}`);
        }
        default:
          return value satisfies never;
      }
    }
  };
}

function pythonFloat(text: string): string {
  if (!Number.isFinite(Number(text))) {
    return `float("${text.replace('Infinity', 'inf').toLowerCase()}")`;
  }
  return /^-?\d+$/.test(text) ? `${text}.0` : text;
}
