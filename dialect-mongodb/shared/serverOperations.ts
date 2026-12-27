// ──────────────────────────────────────────────
// serverOperations.ts: running operations (`$currentOp`) and recorded slow ones (`system.profile`) as the tabs show them.
//
// Their commands hold document values, which the user may see, and can hold credentials, which nobody does: the text goes
// through the redactor before it is cut. Whether an operation may be stopped is decided here, for the window and the worker.
// ──────────────────────────────────────────────

import { redactMongoQuery } from './mongoRedactor';
import { shellText } from './mongoShellText';
import {
  mongoArray,
  mongoObject,
  mongoString,
  objectEntry,
  type MongoObject,
  type MongoValue
} from './mongoValue';

export const COMMAND_TEXT_MAX = 4_000;

/** `darang`: started by Darang, in this window or another. `server`: the server's own work, or a driver watching it. */
export type OperationOwner = 'user' | 'darang' | 'server';

interface OperationCommand {
  /** The command's name, as `find`. */
  readonly name: string;
  /** `database.collection`; empty when it has none. */
  readonly namespace: string;
  /** The command in shell syntax, without credentials and cut when it is long. */
  readonly text: string;
}

export interface OperationSource {
  readonly user?: string;
  readonly application?: string;
  readonly client?: string;
}

export interface ServerOperation extends OperationCommand, OperationSource {
  readonly opId: string;
  readonly owner: OperationOwner;
  /** Why it cannot be stopped from here; absent when it can. */
  readonly stopRefusal?: string;
  readonly host?: string;
  readonly shard?: string;
  /** Absent for work of the server that has no start. */
  readonly durationMs?: number;
  readonly isWaitingForLock: boolean;
  /** It waits for its turn, because as many operations run as the server lets in. */
  readonly isQueued: boolean;
  /** Somebody stopped it, and it has not ended yet. */
  readonly isStopping: boolean;
  /** A stop can leave it half done. */
  readonly isWrite: boolean;
  readonly planSummary?: string;
  /** What it is doing, as `Index Build: scanning collection`. */
  readonly progress?: string;
}

export interface SlowOperation extends OperationCommand, OperationSource {
  readonly atMs?: number;
  readonly durationMs: number;
  readonly keysExamined?: number;
  readonly documentsExamined?: number;
  readonly returned?: number;
  readonly planSummary?: string;
  /** It read the whole collection. */
  readonly isCollectionScan: boolean;
  readonly sortsInMemory: boolean;
  /** The server's name for the error it ended with. */
  readonly error?: string;
}

// ── Reading values ──

function valueAt(object: MongoObject, ...path: readonly string[]): MongoValue | undefined {
  let value: MongoValue | undefined = object;
  for (const name of path) value = value?.kind === 'object' ? objectEntry(value, name) : undefined;
  return value;
}

function objectAt(object: MongoObject, ...path: readonly string[]): MongoObject | undefined {
  const value = valueAt(object, ...path);
  return value?.kind === 'object' ? value : undefined;
}

function textAt(object: MongoObject, ...path: readonly string[]): string | undefined {
  const value = valueAt(object, ...path);
  return value?.kind === 'string' && value.value !== '' ? value.value : undefined;
}

function numberAt(object: MongoObject, ...path: readonly string[]): number | undefined {
  const value = valueAt(object, ...path);
  if (value?.kind !== 'int' && value?.kind !== 'long' && value?.kind !== 'double') return undefined;
  const number = Number(value.text);
  return Number.isFinite(number) ? number : undefined;
}

function isTrueAt(object: MongoObject, ...path: readonly string[]): boolean {
  const value = valueAt(object, ...path);
  return value?.kind === 'bool' && value.value;
}

function defined<K extends string, T>(name: K, value: T | undefined): { [P in K]?: T } {
  return value === undefined ? {} : ({ [name]: value } as { [P in K]?: T });
}

// ── The command ──

/** Without the brackets around it, `{ a: 1 }` reads as a block of statements and not as an object. */
export function redactObjectText(text: string): string {
  const redacted = redactMongoQuery(`(${text})`);
  return redacted.slice(1, redacted.endsWith(')') ? -1 : undefined);
}

/** What drivers and routers add to each command. It says nothing about the operation. */
const PLUMBING: ReadonlySet<string> = new Set([
  'lsid',
  'txnNumber',
  'apiVersion',
  'apiStrict',
  'apiDeprecationErrors',
  'clientOperationKey',
  'databaseVersion',
  'shardVersion',
  'mayBypassWriteBlocking',
  'rawData'
]);
const isPlumbing = (name: string) =>
  PLUMBING.has(name) || (name.startsWith('$') && name !== '$truncated');

/** A text can be a command of its own: a long one is recorded as `{ $truncated: "{ createUser: …" }`. */
function redactTexts(value: MongoValue): MongoValue {
  switch (value.kind) {
    case 'object':
      return mongoObject(value.entries.map(([name, field]) => [name, redactTexts(field)]));
    case 'array':
      return mongoArray(value.items.map(redactTexts));
    case 'string':
      return mongoString(redactMongoQuery(value.value));
    default:
      return value;
  }
}

function commandText(command: MongoObject): string {
  const shown = mongoObject(command.entries.filter(([name]) => !isPlumbing(name)));
  const text = redactObjectText(shellText(redactTexts(shown)));
  return text.length > COMMAND_TEXT_MAX ? `${text.slice(0, COMMAND_TEXT_MAX)}…` : text;
}

/** An update or a delete is recorded as its parts (`{ q, u, multi }`), with its name beside them. */
const PART_NAMES: ReadonlySet<string> = new Set(['q', 'u', 'deleteMany', '$truncated']);

function readCommand(operation: MongoObject, type: string | undefined): OperationCommand {
  // What a `getMore` goes on with says more than its cursor id.
  const command =
    objectAt(operation, 'cursor', 'originatingCommand') ??
    objectAt(operation, 'originatingCommand') ??
    objectAt(operation, 'command') ??
    mongoObject();
  const first = command.entries.find(([name]) => !isPlumbing(name))?.[0];
  const name = first && !PART_NAMES.has(first) ? first : type;
  return {
    name: name && name !== 'none' ? name : '',
    namespace: textAt(operation, 'ns') ?? '',
    text: commandText(command)
  };
}

// ── Running operations ──

const DARANG_COMMENT = 'darang:';
/** The user that members and routers sign in to each other with. */
const INTERNAL_USER = '__system';
/** How a driver watches a server: it asks for news and waits. */
const WATCHING_COMMANDS: ReadonlySet<string> = new Set(['hello', 'isMaster', 'ismaster']);
const INTERNAL_DRIVERS = /^(?:MongoDB Internal Client|NetworkInterfaceTL)/;
const WRITES: ReadonlySet<string> = new Set([
  'insert',
  'update',
  'delete',
  'remove',
  'bulkWrite',
  'findAndModify',
  'findandmodify',
  'mapReduce'
]);
const WRITING_STAGE_RE = /\$(?:out|merge)\b/;

export interface OperationsContext {
  readonly isRouter: boolean;
  /** Which of several routers answered is not known. */
  readonly hasSeveralRouters: boolean;
}

function commentOf(operation: MongoObject): string | undefined {
  return (
    textAt(operation, 'command', 'comment') ??
    textAt(operation, 'cursor', 'originatingCommand', 'comment')
  );
}

function userNames(operation: MongoObject): string[] {
  const users = valueAt(operation, 'effectiveUsers');
  if (users?.kind !== 'array') return [];
  return users.items.flatMap(user => (user.kind === 'object' ? (textAt(user, 'user') ?? []) : []));
}

function ownerOf(operation: MongoObject, users: readonly string[], name: string): OperationOwner {
  if (commentOf(operation)?.startsWith(DARANG_COMMENT)) return 'darang';
  const isConnection = textAt(operation, 'desc')?.startsWith('conn') === true;
  const driver = textAt(operation, 'clientMetadata', 'driver', 'name') ?? '';
  const isServers =
    !isConnection ||
    users.includes(INTERNAL_USER) ||
    // Without sign-in there are no users to tell them by.
    (users.length === 0 && INTERNAL_DRIVERS.test(driver)) ||
    WATCHING_COMMANDS.has(name);
  return isServers ? 'server' : 'user';
}

function refusalToStop(
  owner: OperationOwner,
  opId: string,
  { isRouter, hasSeveralRouters }: OperationsContext
): string | undefined {
  if (owner === 'server') return 'The server started it for its own work.';
  if (owner === 'darang') return 'Darang started it. Stop it in the tab that it runs in.';
  if (isRouterOperation(opId, isRouter) && hasSeveralRouters) {
    return 'This connection has several routers, and which of them runs it is not known.';
  }
  return undefined;
}

/** A router lists the operations of its shards as `shard:id`, and its own as a bare number. */
export const isRouterOperation = (opId: string, isRouter: boolean) =>
  isRouter && !opId.includes(':');

export function readOperation(operation: MongoObject, context: OperationsContext): ServerOperation {
  const opId = textAt(operation, 'opid') ?? String(numberAt(operation, 'opid') ?? '');
  const type = textAt(operation, 'op');
  const command = readCommand(operation, type);
  const users = userNames(operation);
  const owner = ownerOf(operation, users, command.name);
  const micros = numberAt(operation, 'microsecs_running');
  return {
    opId,
    owner,
    ...command,
    // Background work has no command, but says what it is.
    name: command.name || (textAt(operation, 'desc') ?? ''),
    ...defined('stopRefusal', refusalToStop(owner, opId, context)),
    ...defined('user', users.length > 0 ? users.join(', ') : undefined),
    ...defined('application', textAt(operation, 'appName')),
    // A shard knows the client as the one behind its router.
    ...defined('client', textAt(operation, 'client') ?? textAt(operation, 'client_s')),
    ...defined('host', textAt(operation, 'host')),
    ...defined('shard', textAt(operation, 'shard')),
    ...defined('durationMs', micros === undefined ? undefined : micros / 1000),
    isWaitingForLock: isTrueAt(operation, 'waitingForLock'),
    isQueued: objectAt(operation, 'currentQueue') !== undefined,
    isStopping: isTrueAt(operation, 'killPending'),
    isWrite:
      WRITES.has(command.name) || WRITES.has(type ?? '') || WRITING_STAGE_RE.test(command.text),
    ...defined('planSummary', textAt(operation, 'planSummary')),
    ...defined('progress', textAt(operation, 'msg'))
  };
}

/** Of the operations a user asks about; the rest is only shown on request. */
export const isBackground = ({ owner, progress }: ServerOperation) =>
  // Building an index is the server's own work too, but somebody waits for it.
  owner === 'server' && progress === undefined;

// ── Recorded operations ──

export function readSlowOperation(entry: MongoObject): SlowOperation {
  const at = valueAt(entry, 'ts');
  const planSummary = textAt(entry, 'planSummary');
  return {
    ...readCommand(entry, textAt(entry, 'op')),
    ...defined('atMs', at?.kind === 'date' ? Number(at.ms) : undefined),
    durationMs: numberAt(entry, 'millis') ?? 0,
    ...defined('keysExamined', numberAt(entry, 'keysExamined')),
    ...defined('documentsExamined', numberAt(entry, 'docsExamined')),
    ...defined('returned', numberAt(entry, 'nreturned')),
    ...defined('planSummary', planSummary),
    isCollectionScan: planSummary?.includes('COLLSCAN') === true,
    sortsInMemory: isTrueAt(entry, 'hasSortStage'),
    ...defined('user', textAt(entry, 'user')),
    ...defined('application', textAt(entry, 'appName')),
    ...defined('client', textAt(entry, 'client')),
    ...defined('error', textAt(entry, 'errName'))
  };
}
