import { Button, Input, SegmentedControl } from '@host/renderer/ui';
import { readIndexForm } from '@ext/dialect-mongodb/shared/indexForm';
import type { MongoIndex, MongoIndexKey } from '@ext/dialect-mongodb/shared/indexOps';
import { readSearchIndexForm } from '@ext/dialect-mongodb/shared/searchIndexForm';
import {
  DEFAULT_SEARCH_INDEX,
  type MongoSearchIndex,
  type SearchIndexKind
} from '@ext/dialect-mongodb/shared/searchIndexOps';
import { DetailActions, DetailList } from '../table/DetailList';
import { changeIndexes } from './indexChanges.store';
import { IndexFormFields } from './IndexFormFields';
import {
  ejsonText,
  SEARCH_KIND_LABELS,
  secondsText,
  sizeText,
  statusText,
  usesText,
  type IndexRow,
  type SearchIndexRow
} from './indexRows';
import { refusalOf } from './IndexesTable';
import { isDefinitionFixed } from './SearchIndexesTable';

interface DetailsProps<T> {
  readonly tabId: string;
  readonly row: T;
  readonly changeRefusal: string | undefined;
  /** A save was tried, so what is missing is said. */
  readonly hasTried: boolean;
  readonly isSaving: boolean;
}

/** The facts of an index, or the form of a new one. */
export function IndexDetails({
  tabId,
  row,
  changeRefusal,
  hasTried,
  isSaving
}: DetailsProps<IndexRow>) {
  if (row.kind === 'there') {
    return (
      <IndexFacts
        tabId={tabId}
        row={row}
        refusal={refusalOf(row, changeRefusal)}
        isSaving={isSaving}
      />
    );
  }
  const { id, change, problem } = row;
  const typed = readIndexForm(change.form);
  return (
    <div data-testid="mongo-new-index" className="min-h-0 flex-1 overflow-y-auto p-3">
      <Problem text={problem} />
      <IndexFormFields
        form={change.form}
        problems={hasTried && !typed.ok ? typed.problems : {}}
        isDisabled={isSaving}
        dispatch={action => changeIndexes(tabId, { type: 'edit', id, action })}
      />
    </div>
  );
}

function IndexFacts({
  tabId,
  row: { name, index, isHidden, isDropped, problem },
  refusal,
  isSaving
}: {
  readonly tabId: string;
  readonly row: Extract<IndexRow, { kind: 'there' }>;
  readonly refusal: string | undefined;
  readonly isSaving: boolean;
}) {
  const isFixed = refusal !== undefined || isSaving;
  return (
    <div data-testid="mongo-index-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailActions>
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-index-hide"
          disabled={isFixed || isDropped}
          onClick={() => changeIndexes(tabId, { type: 'toggleHidden', index })}
        >
          {isHidden ? 'Unhide' : 'Hide'}
        </Button>
        <Button
          variant={isDropped ? 'secondary' : 'danger'}
          size="sm"
          data-testid="mongo-index-drop"
          disabled={isFixed}
          onClick={() => changeIndexes(tabId, { type: 'toggleDrop', index: name })}
        >
          {isDropped ? 'Keep' : 'Drop'}
        </Button>
        {refusal && <span className="text-text-secondary text-xs">{refusal}</span>}
      </DetailActions>
      <Problem text={problem} />
      <DetailList details={indexFacts(index, isHidden)} />
    </div>
  );
}

const DIRECTION_WORDS: ReadonlyMap<string, string> = new Map([
  ['1', 'ascending'],
  ['-1', 'descending']
]);

function indexFacts(index: MongoIndex, isHidden: boolean) {
  const { keys, use, expireAfterSeconds, isUnique, isSparse, isBuilding } = index;
  const since =
    use?.sinceMs === undefined ? '' : ` since ${new Date(use.sinceMs).toLocaleString()}`;
  const expiry = secondsText(expireAfterSeconds);
  const options = [
    isUnique && 'unique: no two documents with the same values',
    isSparse && 'sparse: leaves out documents without the fields',
    isHidden && 'hidden: the planner ignores it'
  ].filter(Boolean);
  return [
    { label: 'Keys', value: <Keys keys={keys} /> },
    { label: 'Status', value: isBuilding ? 'building' : undefined },
    { label: 'Options', value: options.join('; ') },
    { label: 'Size', value: sizeText(index) },
    { label: 'Used', value: use && `${usesText(index)}${since}` },
    { label: 'Expires after', value: expiry && `${expiry} from the date in the field` },
    { label: 'Only documents that match', value: ejsonText(index.partialFilterEjson) },
    { label: 'Collation', value: ejsonText(index.collationEjson) },
    { label: 'Other options', value: index.otherOptions }
  ];
}

function Keys({ keys }: { readonly keys: readonly MongoIndexKey[] }) {
  return (
    <ol className="m-0 flex list-none flex-col gap-1 p-0">
      {keys.map(({ field, direction }) => (
        <li key={field}>
          <code className="font-mono">{field}</code>{' '}
          <span className="text-text-secondary">{DIRECTION_WORDS.get(direction) ?? direction}</span>
        </li>
      ))}
    </ol>
  );
}

function Problem({ text }: { readonly text: string | undefined }) {
  if (!text) return null;
  return (
    <p
      role="alert"
      data-testid="mongo-index-error"
      className="text-error m-0 px-3 py-2 text-xs wrap-anywhere"
    >
      {text}
    </p>
  );
}

// ── Search indexes ──

const KINDS: { value: SearchIndexKind; label: string }[] = [
  { value: 'search', label: SEARCH_KIND_LABELS.search },
  { value: 'vectorSearch', label: SEARCH_KIND_LABELS.vectorSearch }
];

export function SearchIndexDetails({
  tabId,
  row,
  changeRefusal,
  hasTried,
  isSaving
}: DetailsProps<SearchIndexRow>) {
  const { id, name, searchKind, definition, problem } = row;
  const typed = readSearchIndexForm({ kind: searchKind, name, definition });
  const problems = !typed.ok && (hasTried || row.kind === 'there') ? typed.problems : {};
  const isFixed = isDefinitionFixed(row, changeRefusal);
  const setDefinition = (text: string) =>
    row.kind === 'there'
      ? changeIndexes(tabId, { type: 'editSearch', index: row.index, definition: text })
      : changeIndexes(tabId, {
          type: 'editNewSearch',
          id,
          action: { type: 'setText', field: 'definition', text }
        });
  return (
    <div data-testid="mongo-search-index-details" className="min-h-0 flex-1 overflow-y-auto">
      {row.kind === 'there' && (
        <>
          <DetailActions>
            <Button
              variant={row.isDropped ? 'secondary' : 'danger'}
              size="sm"
              data-testid="mongo-search-index-drop"
              disabled={isSaving || changeRefusal !== undefined}
              onClick={() => changeIndexes(tabId, { type: 'toggleDropSearch', index: name })}
            >
              {row.isDropped ? 'Keep' : 'Drop'}
            </Button>
            {changeRefusal && <span className="text-text-secondary text-xs">{changeRefusal}</span>}
          </DetailActions>
          <SearchIndexFacts index={row.index} />
        </>
      )}
      <Problem text={problem} />
      <fieldset disabled={isSaving} className="m-0 flex flex-col gap-3 border-0 p-3">
        {row.kind === 'new' && (
          <>
            <SegmentedControl
              size="sm"
              ariaLabel="Type of search index"
              value={searchKind}
              options={KINDS}
              onChange={kind =>
                changeIndexes(tabId, {
                  type: 'editNewSearch',
                  id,
                  action: { type: 'setKind', kind }
                })
              }
            />
            <Input
              size="sm"
              label="Name"
              className="font-mono!"
              data-testid="mongo-search-index-name"
              spellCheck={false}
              value={name}
              error={problems.name}
              hint={
                searchKind === 'search'
                  ? `A search that names no index uses "${DEFAULT_SEARCH_INDEX}".`
                  : undefined
              }
              onChange={({ target: { value: text } }) =>
                changeIndexes(tabId, {
                  type: 'editNewSearch',
                  id,
                  action: { type: 'setText', field: 'name', text }
                })
              }
            />
          </>
        )}
        <Input
          multiline
          rows={14}
          size="sm"
          label="Definition"
          className="font-mono!"
          data-testid="mongo-search-index-definition"
          spellCheck={false}
          readOnly={isFixed}
          value={definition}
          error={problems.definition}
          onChange={({ target: { value } }) => setDefinition(value)}
        />
        <p className="text-text-secondary m-0 text-xs">
          {row.kind === 'there'
            ? 'After a change the server builds the index again. Searches use the version before until it is ready.'
            : 'The server builds the index after it has taken it. Searches find nothing in it until it is ready.'}
        </p>
      </fieldset>
    </div>
  );
}

function SearchIndexFacts({ index }: { readonly index: MongoSearchIndex }) {
  const { kind, status, isQueryable, documentCount, message } = index;
  return (
    <DetailList
      details={[
        { label: 'Type', value: SEARCH_KIND_LABELS[kind] },
        {
          label: 'Status',
          value:
            isQueryable && status !== 'READY'
              ? `${statusText(index)}. Searches still use the version before.`
              : statusText(index)
        },
        { label: 'Documents', value: documentCount?.toLocaleString('en-US') },
        {
          label: 'What went wrong',
          value: message && <span className="text-error">{message}</span>
        }
      ]}
    />
  );
}
