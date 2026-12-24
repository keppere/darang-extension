// ──────────────────────────────────────────────
// argumentReader.ts: the arguments of one method call, taken from left to right and checked against what the method
// accepts. `done` refuses what is left over.
// ──────────────────────────────────────────────

import type { CallExpression, Expression, ObjectExpression, SpreadElement } from 'acorn';
import {
  mongoObject,
  type MongoArray,
  type MongoObject,
  type MongoValue,
  type MongoValueKind
} from '../mongoValue';
import {
  BULK_OPERATIONS,
  COMMAND_OPTIONS,
  type MongoCommandWithOptions,
  type MongoOptionType,
  type MongoOptionTypes,
  type MongoUpdate
} from './mongoCommand';
import { readObject, readValue, wholeNumber } from './readValue';
import { refuse } from './scriptError';

const OPTION_WORDS: Readonly<Record<MongoOptionType, string>> = {
  object: 'an object',
  objects: 'an array of objects',
  bool: 'true or false',
  string: 'a text in quotes',
  count: 'a whole number, zero or more',
  index: 'an index name or its key pattern',
  'before or after': '"before" or "after"'
};

function isOptionValue(type: MongoOptionType, value: MongoValue): boolean {
  switch (type) {
    case 'object':
    case 'bool':
    case 'string':
      return value.kind === type;
    case 'objects':
      return value.kind === 'array' && value.items.every(item => item.kind === 'object');
    case 'count':
      return wholeNumber(value) !== undefined;
    case 'index':
      return value.kind === 'string' || value.kind === 'object';
    case 'before or after':
      return value.kind === 'string' && (value.value === 'before' || value.value === 'after');
    default:
      return type satisfies never;
  }
}

export class ArgumentReader {
  private next = 0;

  constructor(
    readonly method: string,
    readonly call: CallExpression
  ) {}

  private take(what: string): Expression | SpreadElement {
    const node = this.call.arguments[this.next];
    if (!node) return refuse(this.call, `${this.method} needs ${what}`);
    this.next++;
    return node;
  }

  private get hasMore(): boolean {
    return this.next < this.call.arguments.length;
  }

  done(): void {
    const extra = this.call.arguments[this.next];
    if (extra) refuse(extra, `${this.method} does not take this argument`);
  }

  private objectNode(what: string): ObjectExpression {
    const node = this.take(what);
    return node.type === 'ObjectExpression'
      ? node
      : refuse(node, `${this.method} needs ${what} as an object`);
  }

  object(what: string): MongoObject {
    return readObject(this.objectNode(what));
  }

  /** An empty object when it is left out. */
  optionalObject(what: string): MongoObject {
    return this.hasMore ? this.object(what) : mongoObject();
  }

  value(what: string, kinds?: readonly MongoValueKind[]): MongoValue {
    const node = this.take(what);
    const value = readValue(node);
    if (kinds && !kinds.includes(value.kind)) refuse(node, `${this.method} needs ${what}`);
    return value;
  }

  optionalValue(what: string, kinds: readonly MongoValueKind[]): MongoValue | undefined {
    return this.hasMore ? this.value(what, kinds) : undefined;
  }

  string(what: string): string {
    const node = this.take(what);
    const value = readValue(node);
    return value.kind === 'string'
      ? value.value
      : refuse(node, `${this.method} needs ${what} as a text in quotes`);
  }

  optionalBool(what: string): boolean {
    const value = this.optionalValue(what, ['bool']);
    return value?.kind === 'bool' && value.value;
  }

  collectionName(what: string): string {
    const node = this.take(what);
    const value = readValue(node);
    const problem = value.kind === 'string' ? collectionNameProblem(value.value) : 'Not a text';
    return value.kind === 'string' && !problem ? value.value : refuse(node, `${problem}`);
  }

  /** An array of objects: a pipeline, documents, operations. */
  objects(what: string): MongoArray {
    const node = this.take(what);
    if (node.type !== 'ArrayExpression') {
      return refuse(node, `${this.method} needs ${what} as an array`);
    }
    for (const item of node.elements) {
      if (item?.type !== 'ObjectExpression') {
        refuse(item ?? node, `Every item of ${what} must be an object`);
      }
    }
    const value = readValue(node);
    return value.kind === 'array' ? value : refuse(node, `${this.method} needs ${what}`);
  }

  /** Update operators or a pipeline. A whole new document is `replaceOne`'s, and would otherwise wipe the old one. */
  update(): MongoUpdate {
    if (this.call.arguments[this.next]?.type === 'ArrayExpression') {
      return this.objects('the update pipeline');
    }
    const node = this.objectNode('the update');
    const update = readObject(node);
    if (!isOperatorUpdate(update)) {
      refuse(
        node,
        'An update needs operators such as $set. To replace the document, use replaceOne.'
      );
    }
    return update;
  }

  replacement(): MongoObject {
    const node = this.objectNode('the new document');
    const replacement = readObject(node);
    if (hasOperator(replacement)) refuse(node, REPLACEMENT_REFUSAL);
    return replacement;
  }

  /** The document of `runCommand`. */
  command(): MongoObject {
    const node = this.objectNode('the command');
    const command = readObject(node);
    const comment = command.entries.findIndex(([name]) => name === 'comment');
    if (comment >= 0) refuse(node.properties[comment], COMMENT_REFUSAL);
    return command;
  }

  bulkOperations(): MongoArray {
    const node = this.call.arguments[this.next];
    const operations = this.objects('the operations');
    if (operations.items.length === 0) refuse(node, 'bulkWrite needs at least one operation');
    operations.items.forEach((operation, at) => {
      const problem = bulkOperationProblem(operation);
      const item = node.type === 'ArrayExpression' ? node.elements[at] : undefined;
      if (problem) refuse(item ?? node, problem);
    });
    return operations;
  }

  /** The options object, if there is one: every name and type is checked. */
  options(command: MongoCommandWithOptions): MongoObject {
    if (!this.hasMore) return mongoObject();
    const node = this.objectNode('its options');
    const options = readObject(node);
    options.entries.forEach(([name, value], at) => {
      checkOption(command, name, value, node.properties[at]);
    });
    return options;
  }

  /** The one argument of a cursor modifier, checked as the option of the same name. */
  modifier(command: MongoCommandWithOptions, name: string): MongoValue {
    const node = this.take('a value');
    const value = readValue(node);
    checkOption(command, name, value, node);
    this.done();
    return value;
  }
}

function checkOption(
  command: MongoCommandWithOptions,
  name: string,
  value: MongoValue,
  node: { start: number; end: number }
): void {
  const types: MongoOptionTypes = COMMAND_OPTIONS[command];
  if (!Object.hasOwn(types, name)) {
    refuse(
      node,
      name === 'comment' ? COMMENT_REFUSAL : `${command} does not support the option "${name}"`
    );
  }
  if (!isOptionValue(types[name], value))
    refuse(node, `"${name}" must be ${OPTION_WORDS[types[name]]}`);
}

export const COMMENT_REFUSAL =
  'Darang sets the comment itself: it finds the operation by it to stop it.';

function isOperatorUpdate(update: MongoValue | undefined): boolean {
  if (update?.kind === 'array') return update.items.every(stage => stage.kind === 'object');
  return (
    update?.kind === 'object' &&
    update.entries.length > 0 &&
    update.entries.every(([key]) => key.startsWith('$'))
  );
}

function bulkOperationProblem(operation: MongoValue): string | undefined {
  const [entry, ...others] = operation.kind === 'object' ? operation.entries : [];
  const required = entry && BULK_OPERATIONS.get(entry[0]);
  if (!required || others.length > 0) {
    return `Each operation is an object with one of ${[...BULK_OPERATIONS.keys()].join(', ')}`;
  }
  const [name, body] = entry;
  const fields = body.kind === 'object' ? body.entries : [];
  const missing = required.find(field => !fields.some(([given]) => given === field));
  if (missing) return `${name} needs "${missing}"`;
  for (const [field, value] of fields) {
    const problem = required.includes(field)
      ? requiredFieldProblem(name, field, value)
      : bulkOptionProblem(name, field, value);
    if (problem) return problem;
  }
  return undefined;
}

function requiredFieldProblem(name: string, field: string, value: MongoValue): string | undefined {
  if (field === 'update') {
    return isOperatorUpdate(value)
      ? undefined
      : `The update of ${name} needs operators such as $set`;
  }
  if (value.kind !== 'object') return `"${field}" of ${name} must be an object`;
  return field === 'replacement' && hasOperator(value) ? REPLACEMENT_REFUSAL : undefined;
}

/** What the methods of the same name take that belongs to the whole `bulkWrite` there. */
const OPTIONS_OF_ALL: ReadonlySet<string> = new Set([
  'let',
  'writeConcern',
  'bypassDocumentValidation'
]);

/** The driver drops a name it does not know, so a misspelled one would change what is written. */
function bulkOptionProblem(name: string, field: string, value: MongoValue): string | undefined {
  const commands: Readonly<Record<string, MongoOptionTypes>> = COMMAND_OPTIONS;
  const types = commands[name];
  if (OPTIONS_OF_ALL.has(field) || !Object.hasOwn(types, field)) {
    return `${name} does not support "${field}" in bulkWrite`;
  }
  return isOptionValue(types[field], value)
    ? undefined
    : `"${field}" of ${name} must be ${OPTION_WORDS[types[field]]}`;
}

const REPLACEMENT_REFUSAL =
  'A replacement is a plain document. To use operators such as $set, use updateOne.';

function hasOperator(document: MongoObject): boolean {
  return document.entries.some(([key]) => key.startsWith('$'));
}

/**
 * Why a name cannot be a collection's. A `$` matters most: `$cmd` was once a collection that ran the commands
 * inserted into its filter.
 */
export function collectionNameProblem(name: string): string | undefined {
  if (name === '') return 'The collection name is empty';
  if (name.includes('$') || name.includes('\0')) {
    return 'A collection name cannot contain "$" or a null character';
  }
  if (name.startsWith('.') || name.endsWith('.')) {
    return 'A collection name cannot start or end with a dot';
  }
  return undefined;
}
