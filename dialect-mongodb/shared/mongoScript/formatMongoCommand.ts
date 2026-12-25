// ──────────────────────────────────────────────
// formatMongoCommand.ts: a command back to shell text, for "copy as shell" and previews. `parseMongoScript` reads the
// text to the same command. Comments and layout of the original text are not in a command, so they are not kept.
// ──────────────────────────────────────────────

import { prettyShellText } from '../mongoShellText';
import {
  mongoString,
  objectEntry,
  withoutEntry,
  type MongoObject,
  type MongoValue
} from '../mongoValue';
import { COLLECTION_METHODS, isDatabaseMember } from './methods';
import type { MongoCommand, MongoExplainVerbosity } from './mongoCommand';

export function formatMongoScript(commands: readonly MongoCommand[]): string {
  return commands.map(command => `${formatMongoCommand(command)};`).join('\n');
}

export function formatMongoCommand(command: MongoCommand): string {
  switch (command.kind) {
    case 'explain':
      return `${formatMongoCommand(command.command)}.explain(${verbosityText(command.verbosity)})`;
    case 'find':
      return `${call(command, findArguments(command.filter, command.options))}${modifiers(command.options)}`;
    case 'findOne': {
      const projection = objectEntry(command.options, 'projection');
      const options = withoutEntry(command.options, 'projection');
      const args = findArguments(command.filter, command.options);
      if (options.entries.length === 0) return call(command, args);
      // Without a projection to put before them, all options go into the third argument.
      return call(command, [command.filter, projection ?? EMPTY, options]);
    }
    case 'aggregate':
      return call(command, [command.pipeline, ...given(command.options)]);
    case 'countDocuments':
    case 'getCollectionInfos':
      return call(command, filterArguments(command.filter, command.options));
    case 'distinct':
      return call(command, [
        mongoString(command.field),
        ...filterArguments(command.filter, command.options)
      ]);
    case 'estimatedDocumentCount':
      return call(command, given(command.options));
    case 'insertOne':
      return call(command, [command.document, ...given(command.options)]);
    case 'insertMany':
      return call(command, [command.documents, ...given(command.options)]);
    case 'updateOne':
    case 'updateMany':
    case 'findOneAndUpdate':
      return call(command, [command.filter, command.update, ...given(command.options)]);
    case 'replaceOne':
    case 'findOneAndReplace':
      return call(command, [command.filter, command.replacement, ...given(command.options)]);
    case 'deleteOne':
    case 'deleteMany':
    case 'findOneAndDelete':
      return call(command, [command.filter, ...given(command.options)]);
    case 'bulkWrite':
      return call(command, [command.operations, ...given(command.options)]);
    case 'createIndex':
    case 'createIndexes':
      return call(command, [command.keys, ...given(command.options)]);
    case 'dropIndex':
    case 'hideIndex':
    case 'unhideIndex':
      return call(command, [command.index]);
    case 'dropIndexes':
      return call(command, command.indexes ? [command.indexes] : []);
    case 'renameCollection': {
      const to = mongoString(command.to);
      return call(command, command.dropTarget ? [to, { kind: 'bool', value: true }] : [to]);
    }
    case 'getIndexes':
    case 'drop':
    case 'getCollectionNames':
    case 'dropDatabase':
      return call(command, []);
    case 'runCommand':
    case 'adminCommand':
      return call(command, [command.command]);
    case 'createCollection':
      return databaseCall('createCollection', [
        mongoString(command.collection),
        ...given(command.options)
      ]);
    case 'createView':
      return databaseCall('createView', [
        mongoString(command.collection),
        mongoString(command.source),
        command.pipeline,
        ...given(command.options)
      ]);
    case 'killOp':
      return call(command, [command.opId]);
    default:
      return command satisfies never;
  }
}

const EMPTY: MongoObject = { kind: 'object', entries: [] };

function call(
  command: { readonly kind: string; readonly collection?: string },
  args: readonly MongoValue[]
): string {
  if (command.collection === undefined) return databaseCall(command.kind, args);
  return `${collectionText(command.collection)}.${command.kind}(${argumentsText(args)})`;
}

function databaseCall(method: string, args: readonly MongoValue[]): string {
  return `db.${method}(${argumentsText(args)})`;
}

function argumentsText(args: readonly MongoValue[]): string {
  return args.map(arg => prettyShellText(arg)).join(', ');
}

/** `db.orders`, or `db.getCollection("…")` for a name that mongosh would take for one of its own methods. */
function collectionText(name: string): string {
  const plain = name.split('.').every(part => /^[A-Za-z_]\w*$/.test(part) && !isMethodName(part));
  return plain ? `db.${name}` : `db.getCollection(${JSON.stringify(name)})`;
}

function isMethodName(name: string): boolean {
  return isDatabaseMember(name) || name === 'explain' || COLLECTION_METHODS.has(name);
}

function given(options: MongoObject): MongoObject[] {
  return options.entries.length > 0 ? [options] : [];
}

function filterArguments(filter: MongoObject, options: MongoObject): MongoObject[] {
  if (options.entries.length > 0) return [filter, options];
  return given(filter);
}

function findArguments(filter: MongoObject, options: MongoObject): MongoValue[] {
  const projection = objectEntry(options, 'projection');
  return projection ? [filter, projection] : given(filter);
}

/** The options of a `find` as calls on its cursor. */
function modifiers(options: MongoObject): string {
  return withoutEntry(options, 'projection')
    .entries.map(([name, value]) => `.${name}(${prettyShellText(value)})`)
    .join('');
}

function verbosityText(verbosity: MongoExplainVerbosity): string {
  return verbosity === 'queryPlanner' ? '' : JSON.stringify(verbosity);
}
