// ──────────────────────────────────────────────
// mongoGuard.ts: the one classifier of commands: does it read or write, must the user confirm it, may a read-only
// connection run it. The renderer asks it before a run, the main process for dashboards and the assistant, and the
// worker enforces it on every path.
//
// It allows what it knows and treats the rest as a write, so a command new to the server is refused, not let through.
// ──────────────────────────────────────────────

import type { MongoCommand, MongoCommandKind } from './mongoScript';
import { COMMAND_OPTIONS } from './mongoScript';
import { mongoObject, objectEntry, type MongoObject, type MongoValue } from './mongoValue';

export interface MongoGuardVerdict {
  readonly access: 'read' | 'write';
  /** Why the user must confirm first; empty when nothing needs it. */
  readonly confirm: readonly string[];
  /** Why it may not run on any connection, whatever the user says. */
  readonly refusal?: string;
  /** Why a read-only connection and the assistant may not run it; absent when they may. */
  readonly readOnlyRefusal?: string;
}

const READ_KINDS: ReadonlySet<MongoCommandKind> = new Set([
  'find',
  'findOne',
  'aggregate',
  'countDocuments',
  'estimatedDocumentCount',
  'distinct',
  'explain',
  'getIndexes',
  'getCollectionNames',
  'getCollectionInfos'
]);

/** Commands whose `explain` only reads. */
const EXPLAINED_READS: ReadonlySet<string> = new Set(['find', 'aggregate', 'count', 'distinct']);

/** Command names are case-sensitive on the server, apart from the two old spellings. */
const READ_COMMANDS: ReadonlySet<string> = new Set([
  ...EXPLAINED_READS,
  'explain',
  'listCollections',
  'listDatabases',
  'listIndexes',
  'listCommands',
  'collStats',
  'dbStats',
  'dataSize',
  'serverStatus',
  'replSetGetStatus',
  'currentOp',
  'connectionStatus',
  'hostInfo',
  'buildInfo',
  'buildinfo',
  'hello',
  'isMaster',
  'ismaster',
  'ping'
]);

const SERVER_JAVASCRIPT: ReadonlySet<string> = new Set([
  '$where',
  '$function',
  '$accumulator',
  'mapReduce',
  'mapreduce'
]);

/** What the server's parts say to each other. Some run JavaScript, and none is meant for, or documented to, a user. */
const INTERNAL_PREFIX = '$_internal';

const WRITING_STAGES: ReadonlyMap<string, string> = new Map([
  ['$out', '$out replaces the whole target collection.'],
  ['$merge', '$merge writes into another collection.']
]);

/** `database` is the one the command runs in, for the question that names it. */
export function guardMongoCommand(command: MongoCommand, database?: string): MongoGuardVerdict {
  const found = namesIn(commandValues(command));
  const stages = [...WRITING_STAGES.keys()].filter(stage => found.has(stage));
  const scripts = [...SERVER_JAVASCRIPT].filter(name => found.has(name));
  const internal = internalRefusal(found);
  const refusal = internal ?? explainRefusal(command);
  const unread = whyNotRead(command);
  const isWrite = unread !== undefined || stages.length > 0;

  const confirm = [
    ...confirmReasons(command, database),
    ...stages.map(stage => WRITING_STAGES.get(stage) ?? stage),
    ...(scripts.length > 0 ? [`It runs JavaScript on the server (${scripts.join(', ')}).`] : [])
  ];
  const readOnlyRefusal =
    internal ??
    unread ??
    (stages.length > 0
      ? `${stages.join(' and ')} cannot run on a read-only connection.`
      : undefined) ??
    (scripts.length > 0
      ? `Server-side JavaScript (${scripts.join(', ')}) cannot run on a read-only connection.`
      : undefined);
  return {
    access: isWrite ? 'write' : 'read',
    confirm,
    ...(refusal ? { refusal } : {}),
    ...(readOnlyRefusal ? { readOnlyRefusal } : {})
  };
}

/** The first stage in the value that writes, at any depth. */
export function writingStageIn(value: MongoValue): string | undefined {
  const names = namesIn([value]);
  return [...WRITING_STAGES.keys()].find(stage => names.has(stage));
}

/**
 * An explain is for looking, so it never gets to run something that writes: whether the server would then write differs
 * between commands and versions. `queryPlanner` runs nothing.
 */
function explainRefusal(command: MongoCommand): string | undefined {
  const stage = explainRunsWrite(command);
  return (
    stage &&
    `An explain that runs the query cannot be used with ${stage}. Use the verbosity "queryPlanner", which only plans it.`
  );
}

/** What would write if the explained command ran, unless it is only planned. */
function explainRunsWrite(command: MongoCommand): string | undefined {
  if (command.kind === 'explain') {
    if (command.verbosity === 'queryPlanner') return undefined;
    return commandValues(command.command).map(writingStageIn).find(Boolean);
  }
  if (command.kind !== 'runCommand' && command.kind !== 'adminCommand') return undefined;
  if (commandName(command.command) !== 'explain') return undefined;
  // Without a verbosity the server runs the command.
  const verbosity = objectEntry(command.command, 'verbosity');
  if (verbosity?.kind === 'string' && verbosity.value === 'queryPlanner') return undefined;
  const [, explained] = command.command.entries[0];
  if (explained.kind !== 'object') return undefined;
  const name = commandName(explained);
  if (name !== undefined && !EXPLAINED_READS.has(name)) return `"${name}"`;
  return writingStageIn(explained);
}

function internalRefusal(names: ReadonlySet<string>): string | undefined {
  const internal = [...names].filter(name => name.startsWith(INTERNAL_PREFIX));
  return internal.length > 0
    ? `${internal.join(' and ')} is for the server's own use and cannot be used here.`
    : undefined;
}

/**
 * Why a value may not be stored on the server as a view's pipeline or an index's partial filter; absent when it may.
 * What is stored runs again with every later read, where nobody is asked, so nothing here can be confirmed.
 */
export function storedValueRefusal(value: MongoValue): string | undefined {
  const names = namesIn([value]);
  const refusal = internalRefusal(names);
  if (refusal) return refusal;
  const forbidden = [...WRITING_STAGES.keys(), ...SERVER_JAVASCRIPT].filter(name =>
    names.has(name)
  );
  return forbidden.length > 0
    ? `${forbidden.join(' and ')} cannot be used here: it would run with every later read.`
    : undefined;
}

/** Why the command itself, whatever its pipelines hold, is not a known read. */
function whyNotRead(command: MongoCommand): string | undefined {
  if (command.kind === 'runCommand' || command.kind === 'adminCommand') {
    if (isReadCommandDocument(command.command)) return undefined;
    const name = commandName(command.command) ?? '';
    return `The command "${name}" cannot run on a read-only connection.`;
  }
  if (command.kind === 'explain') return whyNotRead(command.command);
  if (!READ_KINDS.has(command.kind)) {
    return `${command.kind} cannot run on a read-only connection.`;
  }
  const unknown = unknownOption(command);
  return unknown && `The option "${unknown}" cannot be used on a read-only connection.`;
}

/** The parser refuses these; a command built elsewhere may still carry one, such as the driver's `out`. */
function unknownOption(command: MongoCommand): string | undefined {
  if (!('options' in command)) return undefined;
  const known = COMMAND_OPTIONS[command.kind];
  return command.options.entries.find(([name]) => !Object.hasOwn(known, name))?.[0];
}

// ── Commands sent as a document ──

/** The server takes the first key as the command's name. */
function commandName(document: MongoObject): string | undefined {
  return document.entries[0]?.[0];
}

function isReadCommandDocument(document: MongoObject): boolean {
  const name = commandName(document);
  if (name === undefined || !READ_COMMANDS.has(name)) return false;
  if (name !== 'explain') return true;
  const [, explained] = document.entries[0];
  return explained.kind === 'object' && EXPLAINED_READS.has(commandName(explained) ?? '');
}

// ── Confirmation ──

function confirmReasons(command: MongoCommand, database: string | undefined): string[] {
  switch (command.kind) {
    case 'drop':
      return [`It deletes the collection "${command.collection}" with all its documents.`];
    case 'dropDatabase':
      return [`It deletes the whole database${database ? ` "${database}"` : ''}.`];
    case 'dropIndex':
      return [`It deletes an index of "${command.collection}".`];
    case 'dropIndexes':
      return command.indexes
        ? [`It deletes indexes of "${command.collection}".`]
        : [`It deletes every index of "${command.collection}" except the one on _id.`];
    case 'hideIndex':
    case 'unhideIndex':
      return [`It changes which indexes queries on "${command.collection}" can use (collMod).`];
    case 'deleteMany':
      return matchesEverything(command.filter) ? [deletesAll(command.collection)] : [];
    case 'updateMany':
      return matchesEverything(command.filter) ? [updatesAll(command.collection)] : [];
    case 'bulkWrite':
      return bulkReasons(command.collection, command.operations.items);
    case 'renameCollection':
      return command.dropTarget
        ? [`It deletes the collection "${command.to}" if there is one.`]
        : [];
    case 'killOp':
      return ['It stops an operation on the server.'];
    case 'runCommand':
    case 'adminCommand':
      return isReadCommandDocument(command.command)
        ? []
        : [`"${commandName(command.command) ?? ''}" is not known to only read data.`];
    case 'explain':
      return confirmReasons(command.command, database);
    default:
      return [];
  }
}

function deletesAll(collection: string): string {
  return `The filter is empty: it deletes every document in "${collection}".`;
}

function updatesAll(collection: string): string {
  return `The filter is empty: it updates every document in "${collection}".`;
}

function bulkReasons(collection: string, operations: readonly MongoValue[]): string[] {
  const reasons = new Set<string>();
  for (const operation of operations) {
    for (const [name, body] of operation.kind === 'object' ? operation.entries : []) {
      const filter = body.kind === 'object' ? objectEntry(body, 'filter') : undefined;
      if (!matchesEverything(filter ?? mongoObject())) continue;
      if (name === 'deleteMany') reasons.add(deletesAll(collection));
      if (name === 'updateMany') reasons.add(updatesAll(collection));
    }
  }
  return [...reasons];
}

/** An empty filter, also when it is dressed up: `{ $comment: "…" }`, `{ $or: [{}] }`, `{ $expr: true }`. */
function matchesEverything(filter: MongoValue): boolean {
  return (
    filter.kind === 'object' && filter.entries.every(([key, value]) => alwaysHolds(key, value))
  );
}

function alwaysHolds(key: string, value: MongoValue): boolean {
  const items = value.kind === 'array' ? value.items : [];
  switch (key) {
    case '$comment':
    case '$alwaysTrue':
      return true;
    case '$and':
      return items.every(matchesEverything);
    case '$or':
      return items.some(matchesEverything);
    case '$nor':
      return items.length > 0 && items.every(matchesNothing);
    case '$expr':
      return isTruthy(value);
    case '_id':
      // Every document has one.
      return (
        value.kind === 'object' &&
        value.entries.length > 0 &&
        value.entries.every(([name, wanted]) => name === '$exists' && isTruthy(wanted))
      );
    default:
      return false;
  }
}

function matchesNothing(filter: MongoValue): boolean {
  return (
    filter.kind === 'object' &&
    filter.entries.some(
      ([key, value]) =>
        key === '$alwaysFalse' ||
        (key === '$expr' && isConstant(value) && !isTruthy(value)) ||
        (key === '$nor' && value.kind === 'array' && value.items.some(matchesEverything))
    )
  );
}

/** Whether an expression is a value and not something to compute: `"$paid"` is a field and `{ $gt: … }` an operator. */
function isConstant(value: MongoValue): boolean {
  if (value.kind === 'string') return !value.value.startsWith('$');
  if (value.kind !== 'object') return true;
  return value.entries.every(([name]) => name === '$literal' || !name.startsWith('$'));
}

/** As the server takes a constant for true or false: only `false`, zero, null and undefined are false. */
function isTruthy(value: MongoValue): boolean {
  if (!isConstant(value)) return false;
  switch (value.kind) {
    case 'bool':
      return value.value;
    case 'int':
    case 'long':
    case 'double':
    case 'decimal':
      return Number(value.text) !== 0;
    case 'null':
    case 'undefined':
      return false;
    case 'object': {
      const literal = value.entries.length === 1 ? objectEntry(value, '$literal') : undefined;
      return !literal || literal.kind === 'object' || isTruthy(literal);
    }
    default:
      return true;
  }
}

// ── The walk ──

function commandValues(command: MongoCommand): MongoValue[] {
  if (command.kind === 'explain') return commandValues(command.command);
  return Object.values(command).filter(isMongoValue);
}

/** The other fields of a command are its name, collection names and flags. */
function isMongoValue(field: unknown): field is MongoValue {
  return typeof field === 'object' && field !== null && 'kind' in field;
}

/** Every key in the values, at any depth, except inside `$literal`. */
function namesIn(values: readonly MongoValue[]): Set<string> {
  const names = new Set<string>();
  const pending = [...values];
  for (let value = pending.pop(); value; value = pending.pop()) {
    if (value.kind === 'array') {
      for (const item of value.items) pending.push(item);
    } else if (value.kind === 'code' && value.scope) {
      pending.push(value.scope);
    } else if (value.kind === 'object') {
      // An expression has exactly one key. Next to others, `$literal` is no operator and must not hide anything.
      if (value.entries.length === 1 && value.entries[0][0] === '$literal') continue;
      for (const [key, child] of value.entries) {
        names.add(key);
        pending.push(child);
      }
    }
  }
  return names;
}
