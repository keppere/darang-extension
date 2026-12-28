// ──────────────────────────────────────────────
// parseMongoScript.ts: shell syntax to commands. acorn makes the syntax tree and this file accepts only the shapes it
// knows, so text is never evaluated and anything unknown is an error at its position.
// ──────────────────────────────────────────────

import {
  getLineInfo,
  parse,
  tokTypes,
  tokenizer,
  type CallExpression,
  type Expression,
  type Identifier,
  type Options,
  type Statement
} from 'acorn';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import type { MongoValue } from '../mongoValue';
import { ArgumentReader, COMMENT_REFUSAL, collectionNameProblem } from './argumentReader';
import {
  COLLECTION_METHODS,
  DATABASE_METHODS,
  IGNORED_MODIFIERS,
  METHOD_HINTS,
  isDatabaseMember,
  withModifier
} from './methods';
import {
  COMMAND_OPTIONS,
  type MongoCommand,
  type MongoExplainVerbosity,
  type MongoExplainableCommand
} from './mongoCommand';
import { readValue } from './readValue';
import { MongoScriptError, refuse } from './scriptError';

export const MAX_SCRIPT_BYTES = 1024 * 1024;
/** Counted before parsing: the parser calls itself once per level. */
export const MAX_BRACKET_DEPTH = 200;

export interface MongoStatement {
  readonly command: MongoCommand;
  /** Offsets in the text (UTF-16), the closing semicolon included. */
  readonly start: number;
  readonly end: number;
}

export interface MongoScriptProblem {
  readonly message: string;
  readonly start: number;
  readonly end: number;
  /** 1-based, as the editor counts. */
  readonly line: number;
  readonly column: number;
}

export function scriptProblemText({ message, line, column }: MongoScriptProblem): string {
  return `Line ${line}, column ${column}: ${message}`;
}

export type MongoScriptResult =
  | { readonly ok: true; readonly statements: readonly MongoStatement[] }
  | { readonly ok: false; readonly error: MongoScriptProblem };

/**
 * For every use of acorn on a user's text. From 2025 on a pattern may repeat the name of a group, and acorn then compares
 * each one with all others: 1 MB of them held the thread for minutes. The server refuses such a pattern anyway.
 */
export const ACORN_OPTIONS: Options = {
  ecmaVersion: 2024,
  sourceType: 'script',
  allowHashBang: false
};

export function parseMongoScript(text: string): MongoScriptResult {
  const result = readShellText(text, () => {
    const { body } = parse(text, ACORN_OPTIONS);
    return body.flatMap(node =>
      node.type === 'EmptyStatement' ? [] : readStatement(node as Statement)
    );
  });
  return result.ok ? { ok: true, statements: result.value } : result;
}

export type ShellTextResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: MongoScriptProblem };

/** Runs `read` when the text is within the limits; what it refuses becomes a problem at its position. */
export function readShellText<T>(text: string, read: () => T): ShellTextResult<T> {
  try {
    if (text.length > MAX_SCRIPT_BYTES || utf8ByteLength(text) > MAX_SCRIPT_BYTES) {
      throw new MongoScriptError('The text is longer than 1 MB', 0, 0);
    }
    checkBracketDepth(text);
    return { ok: true, value: read() };
  } catch (err) {
    const { message, start, end } = scriptError(err, text);
    const { line, column } = getLineInfo(text, start);
    return { ok: false, error: { message, start, end, line, column: column + 1 } };
  }
}

function checkBracketDepth(text: string): void {
  const { bracketL, braceL, parenL, dollarBraceL, bracketR, braceR, parenR, eof } = tokTypes;
  const opening = new Set([bracketL, braceL, parenL, dollarBraceL]);
  const closing = new Set([bracketR, braceR, parenR]);
  const tokens = tokenizer(text, ACORN_OPTIONS);
  let depth = 0;
  for (let token = tokens.getToken(); token.type !== eof; token = tokens.getToken()) {
    if (opening.has(token.type)) depth++;
    else if (closing.has(token.type)) depth--;
    if (depth > MAX_BRACKET_DEPTH) {
      throw new MongoScriptError(
        `Brackets are nested more than ${MAX_BRACKET_DEPTH} levels deep`,
        token.start,
        token.end
      );
    }
  }
}

/** Any failure as a script error: the text decides what is thrown here, so nothing may escape as a crash. */
function scriptError(err: unknown, text: string): MongoScriptError {
  if (err instanceof MongoScriptError) return err;
  if (err instanceof SyntaxError && 'pos' in err && typeof err.pos === 'number') {
    const at = Math.min(err.pos, text.length);
    // acorn ends its messages with "(line:column)", which the result carries as fields.
    const isUnfinished = text.slice(at).trim() === '' && err.message.startsWith('Unexpected token');
    const message = isUnfinished
      ? 'The text ends too early. A closing bracket, brace or parenthesis is missing'
      : err.message.replace(/ \(\d+:\d+\)$/, '');
    return new MongoScriptError(shellCommandHint(text, at) ?? message, at, at);
  }
  // Operators nest without brackets (`- - - 1`), so a long enough run of them still ends the parser's stack.
  if (err instanceof RangeError) return new MongoScriptError('The text is nested too deeply', 0, 0);
  throw err;
}

/** `use shop` and `show dbs` are commands of the shell itself; JavaScript stops at their second word. */
function shellCommandHint(text: string, at: number): string | undefined {
  const lineStart = Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf(';', at - 1)) + 1;
  const word = text.slice(lineStart, at).trim();
  if (word === 'use') return OTHER_DATABASE;
  if (word === 'show')
    return 'The navigator shows databases and collections: "show" is not supported.';
  const statement = text.slice(text.lastIndexOf(';', at - 1) + 1, at).trim();
  return SQL_RE.test(word) || SQL_RE.test(statement)
    ? 'This looks like SQL. Write it as a MongoDB statement, such as db.orders.find({ status: "open" }).'
    : undefined;
}

const OTHER_DATABASE =
  'A query runs on the database it was opened for. Open a new query on the other database.';

const SQL_RE =
  /^(?:select|insert|update|delete|create|alter|drop|truncate|with|merge)\b(?!\s*[.(=])/i;

// ── Statements ──

/** One `.name(…)` of a statement. */
interface MethodCall {
  readonly name: string;
  readonly nameNode: Identifier;
  readonly node: CallExpression;
}

function readStatement(node: Statement): MongoStatement {
  if (node.type !== 'ExpressionStatement') {
    return refuse(
      node,
      node.type === 'BlockStatement'
        ? 'A statement starts with "db."'
        : 'Only statements such as db.orders.find({…}) are supported, not JavaScript code.'
    );
  }
  return { command: readCommand(node.expression), start: node.start, end: node.end };
}

type Link =
  | { readonly type: 'name'; readonly name: string; readonly node: Identifier }
  | { readonly type: 'quoted'; readonly name: string; readonly node: Expression }
  | { readonly type: 'call'; readonly node: CallExpression };

/** `db.a.b(…).c(…)` as its links from left to right. A loop, since a chain can be long. */
function readChain(expression: Expression): Link[] {
  const links: Link[] = [];
  let node = expression;
  while (node.type === 'MemberExpression' || node.type === 'CallExpression') {
    if (node.type === 'CallExpression') {
      links.push({ type: 'call', node });
      if (node.callee.type === 'Super') return refuse(node, 'A statement starts with "db."');
      node = node.callee;
      continue;
    }
    const { object, property } = node;
    if (object.type === 'Super' || property.type === 'PrivateIdentifier') {
      return refuse(node, 'A statement starts with "db."');
    }
    if (!node.computed && property.type === 'Identifier') {
      links.push({ type: 'name', name: property.name, node: property });
    } else if (property.type === 'Literal' && typeof property.value === 'string') {
      links.push({ type: 'quoted', name: property.value, node: property });
    } else {
      return refuse(property, 'Only a name in quotes can stand in brackets, as in db["orders"]');
    }
    node = object;
  }
  if (node.type !== 'Identifier' || node.name !== 'db') {
    return refuse(node, 'A statement starts with "db."');
  }
  return links.reverse();
}

function readCommand(expression: Expression): MongoCommand {
  const links = readChain(expression);
  const firstCall = links.findIndex(link => link.type === 'call');
  if (firstCall < 1) {
    return refuse(expression, 'Call a method, as in db.orders.find()');
  }
  const { collection, rest } = readTarget(links, firstCall);
  const [first, ...modifiers] = readCalls(rest);
  if (!first) return refuse(expression, 'Call a method, as in db.orders.find()');
  if (collection === undefined) {
    const read = DATABASE_METHODS.get(first.name);
    if (!read) return unknownMethod(first, 'db');
    return withModifiers(finished(first, read), modifiers);
  }
  if (first.name === 'explain') {
    const verbosity = readVerbosity(first);
    const [explained, ...others] = modifiers;
    if (!explained) return refuse(first.node, 'Say what to explain: db.orders.explain().find({…})');
    const command = withModifiers(readCollectionCall(collection, explained), others);
    return explain(command, verbosity, explained);
  }
  return withModifiers(readCollectionCall(collection, first), modifiers);
}

/** The collection the statement names, and the links that call methods on it (or on `db`). */
function readTarget(links: Link[], firstCall: number): { collection?: string; rest: Link[] } {
  const [first] = links;
  if (first.type === 'quoted') {
    const problem = collectionNameProblem(first.name);
    if (problem) return refuse(first.node, problem);
    return { collection: first.name, rest: links.slice(1) };
  }
  const call = links[1];
  if (first.type === 'name' && first.name === 'getSiblingDB') {
    return refuse(first.node, OTHER_DATABASE);
  }
  if (first.type === 'name' && first.name === 'getCollection' && call.type === 'call') {
    const args = new ArgumentReader('getCollection', call.node);
    const collection = args.collectionName('a collection name');
    args.done();
    return { collection, rest: links.slice(2) };
  }
  // `db.a.b.find()`: every name before the method belongs to the collection.
  const names = links.slice(0, firstCall - 1);
  if (names.length === 0) return { rest: links };
  const parts = names.map(link =>
    link.type === 'name' ? link.name : refuse(link.node, 'Use db.getCollection("…") for this name')
  );
  const collection = parts.join('.');
  if (isDatabaseMember(parts[0])) {
    return refuse(first.node, `Use db.getCollection("${collection}") for this name`);
  }
  const problem = collectionNameProblem(collection);
  if (problem) return refuse(first.node, problem);
  return { collection, rest: links.slice(firstCall - 1) };
}

function readCalls(links: readonly Link[]): MethodCall[] {
  const calls: MethodCall[] = [];
  for (let at = 0; at < links.length; at += 2) {
    const name = links[at];
    const call = links[at + 1];
    if (name.type !== 'name') return refuse(name.node, 'Expected a method such as .find()');
    if (call?.type !== 'call') return refuse(name.node, `Call the method: .${name.name}()`);
    calls.push({ name: name.name, nameNode: name.node, node: call.node });
  }
  return calls;
}

function finished(call: MethodCall, read: (args: ArgumentReader) => MongoCommand): MongoCommand {
  const args = new ArgumentReader(call.name, call.node);
  const command = read(args);
  args.done();
  return command;
}

function readCollectionCall(collection: string, call: MethodCall): MongoCommand {
  const read = COLLECTION_METHODS.get(call.name);
  if (!read) return unknownMethod(call, 'a collection');
  return finished(call, args => read(collection, args));
}

function unknownMethod(call: MethodCall, target: string): never {
  const hint = METHOD_HINTS.get(call.name);
  return refuse(
    call.nameNode,
    `${call.name}() is not supported on ${target}.${hint ? ` ${hint}` : ''}`
  );
}

function withModifiers(start: MongoCommand, modifiers: readonly MethodCall[]): MongoCommand {
  let command = start;
  for (const call of modifiers) {
    if (command.kind === 'explain') return refuse(call.nameNode, 'explain() must come last');
    command = withCall(command, call);
  }
  return command;
}

function withCall(command: MongoCommand, call: MethodCall): MongoCommand {
  const isCursor = command.kind === 'find' || command.kind === 'aggregate';
  if (call.name === 'explain') return explain(command, readVerbosity(call), call);
  if (isCursor && IGNORED_MODIFIERS.has(call.name)) {
    new ArgumentReader(call.name, call.node).done();
    return command;
  }
  if (call.name === 'comment') return refuse(call.nameNode, COMMENT_REFUSAL);
  if (command.kind !== 'find' || !Object.hasOwn(COMMAND_OPTIONS.find, call.name)) {
    return unknownMethod(call, `the result of ${command.kind}()`);
  }
  // `allowDiskUse()` alone means true.
  const value: MongoValue =
    call.name === 'allowDiskUse' && call.node.arguments.length === 0
      ? { kind: 'bool', value: true }
      : new ArgumentReader(call.name, call.node).modifier('find', call.name);
  return withModifier(command, call.name, value);
}

const VERBOSITIES: readonly MongoExplainVerbosity[] = [
  'queryPlanner',
  'executionStats',
  'allPlansExecution'
];

function readVerbosity(call: MethodCall): MongoExplainVerbosity {
  const [node, extra] = call.node.arguments;
  if (!node) return 'queryPlanner';
  const value = readValue(node);
  const verbosity = VERBOSITIES.find(name => value.kind === 'string' && value.value === name);
  if (!verbosity || extra) {
    return refuse(extra ?? node, `explain takes one of "${VERBOSITIES.join('", "')}"`);
  }
  return verbosity;
}

function isExplainable(command: MongoCommand): command is MongoExplainableCommand {
  return ['find', 'aggregate', 'countDocuments', 'distinct'].includes(command.kind);
}

function explain(
  command: MongoCommand,
  verbosity: MongoExplainVerbosity,
  call: MethodCall
): MongoCommand {
  if (!isExplainable(command))
    return refuse(call.nameNode, `${command.kind}() cannot be explained`);
  return { kind: 'explain', verbosity, command };
}
