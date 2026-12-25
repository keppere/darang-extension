// ──────────────────────────────────────────────
// mongoCompletion.ts — completion and hover of the `mongo` query mode.
// ──────────────────────────────────────────────

import type * as monaco from 'monaco-editor';
import type { QueryModeCompletionContext } from '@host/renderer/dialects';
import {
  COLLECTION_METHOD_DOCS,
  CURSOR_METHOD_DOCS,
  DATABASE_METHOD_DOCS,
  EXPRESSION_OPERATORS,
  EXPRESSION_STAGES,
  FIELD_OPERATORS,
  FILTER_OPERATORS,
  STAGE_DOCS,
  UPDATE_OPERATORS,
  VALUE_SNIPPETS,
  type MethodDoc,
  type OperatorDocs
} from '@ext/dialect-mongodb/shared/mongoCatalog';
import { COMMAND_OPTIONS } from '@ext/dialect-mongodb/shared/mongoScript';
import {
  completionPlace,
  openFieldPath,
  type CompletionPlace
} from '@ext/dialect-mongodb/shared/mongoScript/completionContext';
import {
  statementAt,
  statementRanges
} from '@ext/dialect-mongodb/shared/mongoScript/statementRanges';

import { queryPathsOf } from './schema/queryPathsOf';

export interface MongoSuggestion {
  readonly label: string;
  readonly kind: 'collection' | 'method' | 'operator' | 'field' | 'option' | 'value';
  readonly insert: string;
  readonly detail?: string;
}

/** What the database holds, as far as it is known. */
export interface MongoNames {
  readonly collections: readonly string[];
  fields(collection: string): readonly string[];
}

const BARE_NAME_RE = /^[A-Za-z_$][\w$]*$/;
const DOTTED_NAME_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/;

/** `$` starts a placeholder in a snippet. */
const escaped = (text: string) => text.replace(/[\\$}]/g, '\\$&');

function methods(docs: Readonly<Record<string, MethodDoc>>): MongoSuggestion[] {
  return Object.entries(docs).map(([label, { signature, summary, snippet }]) => ({
    label,
    kind: 'method',
    insert: label + snippet,
    detail: `${signature}: ${summary}`
  }));
}

function operators(docs: OperatorDocs): MongoSuggestion[] {
  return Object.entries(docs).map(([label, detail]) => ({
    label,
    kind: 'operator',
    insert: `${escaped(label)}: $0`,
    detail
  }));
}

function fieldKeys(names: MongoNames, collection: string | undefined): MongoSuggestion[] {
  return (collection === undefined ? [] : names.fields(collection)).map(label => ({
    label,
    kind: 'field',
    insert: `${escaped(BARE_NAME_RE.test(label) ? label : JSON.stringify(label))}: $0`
  }));
}

function fieldPaths(names: MongoNames, collection: string | undefined): MongoSuggestion[] {
  return (collection === undefined ? [] : names.fields(collection)).map(name => ({
    label: `"$${name}"`,
    kind: 'field',
    insert: escaped(JSON.stringify(`$${name}`))
  }));
}

function collectionNames(names: MongoNames): MongoSuggestion[] {
  return names.collections.map(name => ({
    label: name,
    kind: 'collection',
    insert: escaped(DOTTED_NAME_RE.test(name) ? name : `getCollection(${JSON.stringify(name)})`)
  }));
}

const VALUES: readonly MongoSuggestion[] = Object.entries(VALUE_SNIPPETS).map(
  ([label, insert]) => ({ label, kind: 'value', insert })
);

export function mongoSuggestions(
  textBefore: string,
  names: MongoNames
): readonly MongoSuggestion[] {
  const place = completionPlace(textBefore);
  if (openFieldPath(textBefore) !== undefined) {
    const isValue = place?.kind === 'value' && place.method === 'aggregate';
    return isValue ? fieldPaths(names, place.collection) : [];
  }
  switch (place?.kind) {
    case undefined:
      return [];
    case 'start':
      return [{ label: 'db', kind: 'value', insert: 'db.', detail: 'The database of this tab' }];
    case 'database':
      return [...collectionNames(names), ...methods(DATABASE_METHOD_DOCS)];
    case 'collection':
      return methods(COLLECTION_METHOD_DOCS);
    case 'cursor':
      return place.method === 'find' ? methods(CURSOR_METHOD_DOCS) : explainOnly(place.method);
    case 'key':
      return keySuggestions(place, names);
    case 'value':
      return place.method === 'aggregate' && place.path.length > 0
        ? [...fieldPaths(names, place.collection), ...VALUES]
        : VALUES;
    default:
      return place satisfies never;
  }
}

function explainOnly(method: string): MongoSuggestion[] {
  const canExplain = ['aggregate', 'countDocuments', 'distinct'].includes(method);
  return canExplain ? methods({ explain: CURSOR_METHOD_DOCS.explain }) : [];
}

type KeyPlace = Extract<CompletionPlace, { kind: 'key' }>;

function keySuggestions(place: KeyPlace, names: MongoNames): MongoSuggestion[] {
  const { method, argument, path, collection } = place;
  const fields = fieldKeys(names, collection);
  if (method === 'aggregate') {
    return argument === 0 ? pipelineKeys(path, fields) : optionKeys('aggregate', path);
  }
  if (['sort', 'min', 'max', 'createIndex', 'createIndexes'].includes(method) && argument === 0) {
    return path.length === 0 ? fields : [];
  }
  if (method === 'insertOne' || method === 'insertMany') {
    return argument === 0 && path.length === 0 ? fields : optionKeys(method, path);
  }
  const isUpdate = ['updateOne', 'updateMany', 'findOneAndUpdate'].includes(method);
  if (argument === (method === 'distinct' ? 1 : 0)) return filterKeys(path, fields);
  if (isUpdate && argument === 1) {
    if (path.length === 0) return operators(UPDATE_OPERATORS);
    return path.length === 1 ? fields : [];
  }
  if (['find', 'findOne', 'replaceOne', 'findOneAndReplace'].includes(method) && argument === 1) {
    return path.length === 0 ? fields : [];
  }
  return optionKeys(method, path);
}

function filterKeys(path: readonly string[], fields: MongoSuggestion[]): MongoSuggestion[] {
  const last = path.at(-1);
  if (last === '$expr') return operators(EXPRESSION_OPERATORS);
  const isWholeFilter = last === undefined || ['$and', '$or', '$nor'].includes(last);
  return isWholeFilter ? [...fields, ...operators(FILTER_OPERATORS)] : operators(FIELD_OPERATORS);
}

/** `path` starts at the outer pipeline; a pipeline inside `$lookup`, `$unionWith` or `$facet` starts over. */
function pipelineKeys(path: readonly string[], fields: MongoSuggestion[]): MongoSuggestion[] {
  const [stage, ...inner] = path;
  if (stage === undefined) return operators(STAGE_DOCS);
  if (stage === '$facet') return inner.length === 0 ? [] : pipelineKeys(inner.slice(1), fields);
  if (inner[0] === 'pipeline') return pipelineKeys(inner.slice(1), fields);
  if (stage === '$match') return filterKeys(inner, fields);
  if (stage === '$sort') return inner.length === 0 ? fields : [];
  if (!EXPRESSION_STAGES.has(stage)) return [];
  if (inner.length === 0 && stage === '$group') {
    return [{ label: '_id', kind: 'field', insert: '_id: $0', detail: 'What to group by' }];
  }
  return inner.length === 0 ? fields : operators(EXPRESSION_OPERATORS);
}

function optionKeys(method: string, path: readonly string[]): MongoSuggestion[] {
  const known = new Map<string, object>(Object.entries(COMMAND_OPTIONS)).get(method);
  if (!known || path.length > 0) return [];
  return Object.entries(known).map(([label, type]) => ({
    label,
    kind: 'option',
    insert: `${label}: $0`,
    detail: String(type)
  }));
}

// ── Monaco ──

const ICONS: Readonly<
  Record<MongoSuggestion['kind'], keyof typeof monaco.languages.CompletionItemKind>
> = {
  collection: 'Class',
  method: 'Method',
  operator: 'Operator',
  field: 'Field',
  option: 'Property',
  value: 'Value'
};

/** Fields and collections before operators and methods. */
const ORDER: Readonly<Record<MongoSuggestion['kind'], string>> = {
  field: '0',
  collection: '0',
  option: '1',
  method: '2',
  operator: '2',
  value: '3'
};

export function createMongoCompletionProviders(ctx: QueryModeCompletionContext): {
  completionProvider: monaco.languages.CompletionItemProvider;
  hoverProvider: monaco.languages.HoverProvider;
} {
  const { CompletionItemKind, CompletionItemInsertTextRule } = ctx.monaco.languages;
  return {
    completionProvider: {
      triggerCharacters: ['.', '$', '{', ' '],
      provideCompletionItems: async (model, position) => {
        const text = model.getValue();
        const offset = model.getOffsetAt(position);
        const statement = statementAt(text, offset, statementRanges(text));
        const isInside = statement && statement.start <= offset && offset <= statement.end + 1;
        const textBefore = text.slice(isInside ? statement.start : lineStart(text, offset), offset);

        const place = completionPlace(textBefore);
        const collection =
          place && 'collection' in place && place.kind !== 'collection'
            ? place.collection
            : undefined;
        const names = await namesFor(ctx, collection);
        const openPath = openFieldPath(textBefore);
        const word = openPath ?? /[$\w]*$/.exec(textBefore)?.[0] ?? '';
        // The editor has closed the quote already.
        const isClosed = openPath !== undefined && text[offset] === openPath[0];
        const range: monaco.IRange = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: position.column - word.length,
          endColumn: position.column + (isClosed ? 1 : 0)
        };
        return {
          suggestions: mongoSuggestions(textBefore, names).map(
            ({ label, kind, insert, detail }) => ({
              label,
              kind: CompletionItemKind[ICONS[kind]],
              insertText: insert,
              insertTextRules: CompletionItemInsertTextRule.InsertAsSnippet,
              sortText: ORDER[kind] + label,
              range,
              ...(detail === undefined ? {} : { detail })
            })
          )
        };
      }
    },
    hoverProvider: { provideHover: (model, position) => hover(model, position) }
  };
}

function lineStart(text: string, offset: number): number {
  return text.lastIndexOf('\n', offset - 1) + 1;
}

/** The database's collections, and the fields of the one that is written about. */
async function namesFor(
  { getSchema, connectionId, database }: QueryModeCompletionContext,
  collection: string | undefined
): Promise<MongoNames> {
  const collections = getSchema().map(({ table }) => table.name);
  const isKnown = collection !== undefined && collections.includes(collection);
  // Without its fields, a collection still has operators to offer.
  const paths = isKnown
    ? await queryPathsOf({ connectionId, database, collection }).catch(() => [])
    : [];
  return { collections, fields: () => paths.map(({ path }) => path) };
}

function hover(
  model: monaco.editor.ITextModel,
  position: monaco.Position
): monaco.languages.Hover | null {
  const line = model.getLineContent(position.lineNumber);
  for (const match of line.matchAll(/\$?[A-Za-z]\w*/g)) {
    const start = match.index + 1;
    const end = start + match[0].length;
    if (position.column < start || position.column > end) continue;
    const text = wordDoc(match[0], line[match.index - 1] === '.');
    if (!text) return null;
    const { lineNumber } = position;
    return {
      range: {
        startLineNumber: lineNumber,
        endLineNumber: lineNumber,
        startColumn: start,
        endColumn: end
      },
      contents: [{ value: text }]
    };
  }
  return null;
}

function wordDoc(word: string, isMethod: boolean): string | undefined {
  if (word.startsWith('$')) {
    const docs = [
      STAGE_DOCS,
      FILTER_OPERATORS,
      FIELD_OPERATORS,
      UPDATE_OPERATORS,
      EXPRESSION_OPERATORS
    ];
    const found = new Set(docs.flatMap(group => (Object.hasOwn(group, word) ? [group[word]] : [])));
    return found.size > 0 ? `**${word}** ${[...found].join(' · ')}` : undefined;
  }
  if (!isMethod) return undefined;
  const groups = [COLLECTION_METHOD_DOCS, DATABASE_METHOD_DOCS, CURSOR_METHOD_DOCS];
  const doc = groups.find(group => Object.hasOwn(group, word))?.[word];
  return doc && `**${doc.signature}** ${doc.summary}`;
}
