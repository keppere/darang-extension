// ──────────────────────────────────────────────
// indexRows.ts: the rows and columns of the two tables of the Indexes tab: what the server has, with what is not saved yet.
// ──────────────────────────────────────────────

import { formatBytesKB } from '@host/renderer/platform';
import {
  changesOf,
  indexDirectionsText,
  indexKeysText,
  rowIdOf,
  searchRowIdOf,
  type IndexChange,
  type IndexChanges
} from '@ext/dialect-mongodb/shared/indexChanges';
import { defaultIndexName, type MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoSearchIndex, SearchIndexKind } from '@ext/dialect-mongodb/shared/searchIndexOps';
import type { RowMark } from '../table/gridModel';
import type { MongoColumn, Tone } from '../table/mongoTableRows';

type ChangeOf<K extends IndexChange['kind']> = Extract<IndexChange, { kind: K }>;

export type IndexRow = {
  readonly id: string;
  readonly name: string;
  readonly isHidden: boolean;
  readonly problem?: string;
} & (
  | { readonly kind: 'new'; readonly change: ChangeOf<'create'> }
  | {
      readonly kind: 'there';
      readonly index: MongoIndex;
      readonly isDropped: boolean;
      readonly isHiddenChanged: boolean;
    }
);

export type SearchIndexRow = {
  readonly id: string;
  readonly name: string;
  readonly searchKind: SearchIndexKind;
  /** In shell syntax. */
  readonly definition: string;
  readonly problem?: string;
} & (
  | { readonly kind: 'new'; readonly change: ChangeOf<'createSearch'> }
  | {
      readonly kind: 'there';
      readonly index: MongoSearchIndex;
      readonly isDropped: boolean;
      readonly isEdited: boolean;
    }
);

type Changes = Pick<IndexChanges, 'list'>;

export function indexRows(indexes: readonly MongoIndex[], changes: Changes): IndexRow[] {
  const drops = new Map(changesOf(changes, 'drop').map(change => [change.index, change]));
  const hidden = new Map(changesOf(changes, 'setHidden').map(change => [change.index, change]));
  const there = indexes.map((index): IndexRow => {
    const { name } = index;
    const [drop, setHidden] = [drops.get(name), hidden.get(name)];
    return {
      kind: 'there',
      id: rowIdOf(name),
      name,
      index,
      isHidden: setHidden?.isHidden ?? index.isHidden,
      isDropped: drop !== undefined,
      isHiddenChanged: setHidden !== undefined,
      problem: (drop ?? setHidden)?.problem
    };
  });
  const added = changesOf(changes, 'create').map((change): IndexRow => {
    const { id, form, problem } = change;
    const named = form.keys.filter(({ field }) => field.trim() !== '');
    const name = form.name.trim() || defaultIndexName(named);
    return { kind: 'new', id, name, change, isHidden: form.isHidden, problem };
  });
  return [...there, ...added];
}

export function searchIndexRows(
  indexes: readonly MongoSearchIndex[],
  changes: Changes
): SearchIndexRow[] {
  const drops = new Map(changesOf(changes, 'dropSearch').map(change => [change.index, change]));
  const edits = new Map(changesOf(changes, 'editSearch').map(change => [change.index, change]));
  const there = indexes.map((index): SearchIndexRow => {
    const { name, kind, definitionEjson } = index;
    const [drop, edit] = [drops.get(name), edits.get(name)];
    return {
      kind: 'there',
      id: searchRowIdOf(name),
      name,
      searchKind: kind,
      definition: edit?.form.definition ?? ejsonText(definitionEjson) ?? '',
      index,
      isDropped: drop !== undefined,
      isEdited: edit !== undefined,
      problem: (drop ?? edit)?.problem
    };
  });
  const added = changesOf(changes, 'createSearch').map((change): SearchIndexRow => {
    const { id, form, problem } = change;
    const { name, kind, definition } = form;
    return { kind: 'new', id, name, searchKind: kind, definition, change, problem };
  });
  return [...there, ...added];
}

export const rowIdOfRow = ({ id }: { readonly id: string }) => id;
export const isNewRow = ({ kind }: IndexRow | SearchIndexRow) => kind === 'new';

export function indexMark(row: IndexRow): RowMark | undefined {
  if (row.kind === 'new') return undefined;
  if (row.isDropped) return 'deleted';
  return row.isHiddenChanged ? ['Hidden'] : undefined;
}

export function searchIndexMark(row: SearchIndexRow): RowMark | undefined {
  if (row.kind === 'new') return undefined;
  if (row.isDropped) return 'deleted';
  return row.isEdited ? ['Definition'] : undefined;
}

// ── Texts ──

export const ejsonText = (ejson: string | undefined) =>
  ejson === undefined ? undefined : shellText(readEjson(ejson));

const yes = (isOn: boolean) => (isOn ? 'yes' : undefined);

export const secondsText = (seconds: number | undefined) =>
  seconds === undefined ? undefined : `${seconds.toLocaleString('en-US')} s`;

export const usesText = (index: MongoIndex) =>
  index.use && `${index.use.operations.toLocaleString('en-US')} times`;

export const sizeText = ({ sizeBytes }: MongoIndex) =>
  sizeBytes === undefined ? undefined : formatBytesKB(sizeBytes);

const isThere = <T extends { readonly kind: string }>(
  row: T
): row is Extract<T, { kind: 'there' }> => row.kind === 'there';

const COLUMNS: readonly MongoColumn<IndexRow>[] = [
  { name: 'Name', text: ({ name }) => name || undefined },
  {
    name: 'Keys',
    text: row =>
      isThere(row)
        ? indexDirectionsText(row.index.keys)
        : indexKeysText(row.change.form.keys) || undefined
  },
  {
    name: 'Unique',
    text: row => yes(isThere(row) ? row.index.isUnique : row.change.form.isUnique)
  },
  {
    name: 'Sparse',
    text: row => yes(isThere(row) ? row.index.isSparse : row.change.form.isSparse)
  },
  { name: 'Hidden', text: ({ isHidden }) => yes(isHidden) },
  {
    name: 'Size',
    isNumber: true,
    text: row => (isThere(row) ? sizeText(row.index) : undefined),
    sortBy: row => (isThere(row) ? row.index.sizeBytes : undefined)
  },
  {
    name: 'Used',
    isNumber: true,
    text: row => (isThere(row) ? usesText(row.index) : undefined),
    sortBy: row => (isThere(row) ? row.index.use?.operations : undefined)
  },
  {
    name: 'Expires after',
    isNumber: true,
    text: row =>
      isThere(row)
        ? secondsText(row.index.expireAfterSeconds)
        : row.change.form.expireAfter && `${row.change.form.expireAfter} s`,
    sortBy: row => (isThere(row) ? row.index.expireAfterSeconds : undefined)
  },
  {
    name: 'Only documents that match',
    text: row =>
      isThere(row) ? ejsonText(row.index.partialFilterEjson) : row.change.form.partialFilter
  },
  {
    name: 'Collation',
    text: row => (isThere(row) ? ejsonText(row.index.collationEjson) : row.change.form.collation)
  }
];
const WITH_OTHER_OPTIONS: readonly MongoColumn<IndexRow>[] = [
  ...COLUMNS,
  {
    name: 'Other options',
    text: row => (isThere(row) ? row.index.otherOptions : undefined)
  }
];

export function indexColumns(indexes: readonly MongoIndex[]): readonly MongoColumn<IndexRow>[] {
  return indexes.some(({ otherOptions }) => otherOptions) ? WITH_OTHER_OPTIONS : COLUMNS;
}

export const SEARCH_KIND_LABELS: Readonly<Record<SearchIndexKind, string>> = {
  search: 'Search',
  vectorSearch: 'Vector Search'
};

const STATUS_LOOKS: ReadonlyMap<string, { readonly label: string; readonly tone: Tone }> = new Map([
  ['PENDING', { label: 'waiting to be built', tone: 'warning' }],
  ['BUILDING', { label: 'building', tone: 'warning' }],
  ['READY', { label: 'ready', tone: 'success' }],
  ['STALE', { label: 'out of date', tone: 'warning' }],
  ['FAILED', { label: 'failed', tone: 'error' }],
  ['DELETING', { label: 'being dropped', tone: 'warning' }]
]);

export const statusText = ({ status }: MongoSearchIndex) =>
  STATUS_LOOKS.get(status)?.label ?? status.toLowerCase();

const statusTone = (text: string): Tone =>
  [...STATUS_LOOKS.values()].find(({ label }) => label === text)?.tone ?? 'neutral';

export const SEARCH_INDEX_COLUMNS: readonly MongoColumn<SearchIndexRow>[] = [
  { name: 'Name', text: ({ name }) => name || undefined },
  { name: 'Type', text: ({ searchKind }) => SEARCH_KIND_LABELS[searchKind] },
  {
    name: 'Status',
    text: row => (isThere(row) ? statusText(row.index) : undefined),
    tone: statusTone
  },
  {
    name: 'Documents',
    isNumber: true,
    text: row => (isThere(row) ? row.index.documentCount?.toLocaleString('en-US') : undefined),
    sortBy: row => (isThere(row) ? row.index.documentCount : undefined)
  },
  { name: 'Definition', text: ({ definition }) => definition.replace(/\s*\n\s*/g, ' ') }
];
