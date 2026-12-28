// ──────────────────────────────────────────────
// The Indexes tab of a collection: its indexes and, on a server with Search, its search indexes. New, hidden and dropped
// ones wait in the save bar.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { formatBytesKB } from '@host/renderer/platform';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, LogoLoader, SegmentedControl } from '@host/renderer/ui';
import {
  changeCommand,
  changeProblem,
  changesSummary,
  changeTitle,
  type IndexChanges
} from '@ext/dialect-mongodb/shared/indexChanges';
import type { MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { countText } from '@ext/dialect-mongodb/shared/stagedEdits';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { ReviewChanges } from '../table/ReviewChanges';
import { SaveBar } from '../table/SaveBar';
import { FilterBox, ScreenBar } from '../table/ScreenBar';
import { ScreenFooter } from '../table/ScreenFooter';
import { WithDrawer } from '../table/WithDrawer';
import { changeIndexes, useIndexChanges } from './indexChanges.store';
import { IndexDetails, SearchIndexDetails } from './IndexDetails';
import { indexRows, searchIndexRows } from './indexRows';
import { IndexesTable } from './IndexesTable';
import { SearchIndexesTable } from './SearchIndexesTable';
import { useMongoIndexes, type MongoIndexes } from './useMongoIndexes';
import { useSaveIndexes } from './useSaveIndexes';
import { useSearchIndexes, type SearchIndexesState } from './useSearchIndexes';

const NO_INDEXES: readonly MongoIndex[] = [];

const PARTS: { value: 'indexes' | 'search'; label: string }[] = [
  { value: 'indexes', label: 'Indexes' },
  { value: 'search', label: 'Search Indexes' }
];

export function MongoIndexesTab({ tabId, payload, isActive }: TabViewProps<'mongo-indexes'>) {
  const read = useMongoIndexes(payload);
  const { list, isConnected, isLoading } = read;
  const search = useSearchIndexes(payload, isActive);
  const changes = useIndexChanges(tabId);
  const [filter, setFilter] = useState('');
  const [refused, setRefused] = useState<string>();
  const [isReviewing, setIsReviewing] = useState(false);
  const indexes = list?.indexes ?? NO_INDEXES;
  const reload = () => {
    read.reload();
    search.reload();
  };
  const { notes, save, stop } = useSaveIndexes(tabId, payload, indexes, reload);

  const searched = search.answer?.kind === 'listed' ? search.answer : undefined;
  const isSearch = changes.isSearch && searched !== undefined;
  const rows = useMemo(() => indexRows(indexes, changes), [indexes, changes]);
  const searchRows = useMemo(
    () => searchIndexRows(searched?.indexes ?? [], changes),
    [searched, changes]
  );
  const changeRefusal = isConnected
    ? isSearch
      ? searched.changeRefusal
      : list?.changeRefusal
    : 'Not connected';

  const { openId, hasTried, isSaving } = changes;
  const openRow = isSearch ? undefined : rows.find(({ id }) => id === openId);
  const openSearchRow = isSearch ? searchRows.find(({ id }) => id === openId) : undefined;
  const open = (id: string | undefined) => changeIndexes(tabId, { type: 'open', id });
  const tableProps = {
    tabId,
    filter,
    changeRefusal,
    onOpen: ({ id }: { readonly id: string }) => open(id),
    onSelect: ({ id }: { readonly id: string }) => {
      if (openRow ?? openSearchRow) open(id);
    },
    onRefused: setRefused
  };
  const detailsProps = { tabId, changeRefusal, hasTried, isSaving };
  const drawer = () => {
    if (openRow) {
      const title = openRow.kind === 'new' ? 'New index' : openRow.name;
      return { title, body: <IndexDetails key={openRow.id} {...detailsProps} row={openRow} /> };
    }
    if (!openSearchRow) return undefined;
    return {
      title: openSearchRow.kind === 'new' ? 'New search index' : openSearchRow.name,
      body: <SearchIndexDetails key={openSearchRow.id} {...detailsProps} row={openSearchRow} />
    };
  };

  return (
    <div data-testid="mongo-indexes-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <ScreenBar>
        {searched && (
          <SegmentedControl
            size="sm"
            ariaLabel="Kind of index"
            value={isSearch ? 'search' : 'indexes'}
            options={PARTS}
            onChange={part =>
              changeIndexes(tabId, { type: 'showSearch', isSearch: part === 'search' })
            }
          />
        )}
        <FilterBox
          label={isSearch ? 'Filter search indexes' : 'Filter indexes'}
          value={filter}
          testId="mongo-indexes-filter"
          onChange={setFilter}
        />
        <Button
          variant="secondary"
          size="sm"
          data-testid={isSearch ? 'mongo-search-index-new' : 'mongo-indexes-new'}
          disabled={!list || changeRefusal !== undefined || isSaving}
          title={changeRefusal}
          onClick={() => {
            setFilter('');
            changeIndexes(tabId, { type: isSearch ? 'addSearch' : 'add' });
          }}
        >
          <Plus size={13} aria-hidden="true" />
          {isSearch ? 'New Search Index' : 'New Index'}
        </Button>
      </ScreenBar>
      <IndexNotices
        connectionId={payload.connectionId}
        read={read}
        search={search}
        isSearch={isSearch}
        notes={refused ? [...notes, refused] : notes}
      />
      <WithDrawer drawer={drawer()} onClose={() => open(undefined)}>
        <div className="flex min-h-0 flex-1 flex-col" aria-busy={isLoading}>
          {!list && <NoList connectionId={payload.connectionId} read={read} />}
          {list && !isSearch && <IndexesTable {...tableProps} indexes={indexes} rows={rows} />}
          {list && isSearch && <SearchIndexesTable {...tableProps} rows={searchRows} />}
        </div>
        <ScreenFooter
          text={
            isSearch
              ? countText(searchRows.length, 'search index', 'search indexes')
              : footerText(list && indexes)
          }
          isRunning={isLoading}
          refreshTestId="mongo-indexes-refresh"
          canRefresh={isConnected}
          onRefresh={() => {
            setRefused(undefined);
            reload();
          }}
        />
      </WithDrawer>
      <IndexesSaveBar
        tabId={tabId}
        collection={payload.collection}
        isActive={isActive}
        changes={changes}
        refusal={isConnected ? list?.changeRefusal : 'Not connected'}
        isReviewing={isReviewing}
        setIsReviewing={setIsReviewing}
        onSave={() => {
          setRefused(undefined);
          void save();
        }}
        onStop={stop}
      />
    </div>
  );
}

function footerText(indexes: readonly MongoIndex[] | undefined): string {
  if (!indexes) return '';
  const sizes = indexes.flatMap(({ sizeBytes }) => sizeBytes ?? []);
  const total = sizes.reduce((sum, bytes) => sum + bytes, 0);
  const since = indexes.find(({ use }) => use?.sinceMs !== undefined)?.use?.sinceMs;
  return [
    countText(indexes.length, 'index', 'indexes'),
    ...(sizes.length > 0 ? [`${formatBytesKB(total)} on disk`] : []),
    ...(since === undefined ? [] : [`use counted since ${new Date(since).toLocaleString()}`])
  ].join(' · ');
}

function IndexesSaveBar({
  tabId,
  collection,
  isActive,
  changes,
  refusal,
  isReviewing,
  setIsReviewing,
  onSave,
  onStop
}: {
  readonly tabId: string;
  readonly collection: string;
  readonly isActive: boolean;
  readonly changes: IndexChanges;
  readonly refusal: string | undefined;
  readonly isReviewing: boolean;
  readonly setIsReviewing: (isReviewing: boolean) => void;
  readonly onSave: () => void;
  readonly onStop: () => void;
}) {
  const { list, isSaving, hasTried } = changes;
  if (list.length === 0) return null;
  const problemOf = (change: (typeof list)[number]) =>
    change.problem ?? (hasTried ? changeProblem(change) : undefined);
  const failed = list.map(problemOf).find(problem => problem !== undefined);
  const discardAll = async () => {
    const isSure =
      list.length === 1 ||
      (await hostDialogs.confirm({
        title: 'Discard Changes',
        message: `Discard all ${list.length} changes to indexes that are not saved?`,
        confirmText: 'Discard',
        isDangerous: true
      }));
    if (isSure) changeIndexes(tabId, { type: 'discardAll' });
  };
  return (
    <SaveBar
      testId="mongo-indexes"
      isActive={isActive}
      summary={changesSummary(changes)}
      isSaving={isSaving}
      problem={refusal}
      onDiscard={() => void discardAll()}
      onReview={() => setIsReviewing(true)}
      onSave={onSave}
      onStop={onStop}
    >
      {failed && (
        <Notice testId="mongo-indexes-save-error" tone="error">
          {failed}
        </Notice>
      )}
      {isReviewing && (
        <ReviewChanges
          testId="mongo-indexes-review"
          changes={list.map(change => ({
            id: change.id,
            title: changeTitle(change),
            problem: problemOf(change),
            command: changeCommand(collection, change)
          }))}
          isSaving={isSaving}
          canSave={refusal === undefined}
          onDiscard={id => changeIndexes(tabId, { type: 'discard', id })}
          onSave={() => {
            setIsReviewing(false);
            onSave();
          }}
          onClose={() => setIsReviewing(false)}
        />
      )}
    </SaveBar>
  );
}

function IndexNotices({
  connectionId,
  read: { list, error, isConnected },
  search,
  isSearch,
  notes
}: {
  readonly connectionId: string;
  readonly read: MongoIndexes;
  readonly search: SearchIndexesState;
  readonly isSearch: boolean;
  readonly notes: readonly string[];
}) {
  if (!list) return null;
  return (
    <>
      {!isConnected && (
        <Notice testId="mongo-indexes-disconnected" tone="warning">
          Disconnected. These indexes were read before.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {error && (
        <Notice testId="mongo-indexes-error" tone="error">
          {error}
        </Notice>
      )}
      {search.error && (
        <Notice testId="mongo-search-indexes-error" tone="error">
          The search indexes could not be read: {search.error}
        </Notice>
      )}
      {notes.map(note => (
        <Notice key={note} testId="mongo-indexes-note" tone="info">
          {note}
        </Notice>
      ))}
      {isConnected && list.changeRefusal && (
        <Notice testId="mongo-indexes-refusal" tone="info">
          {list.changeRefusal}
        </Notice>
      )}
      {!isSearch && list.sizeUnavailable && (
        <Notice testId="mongo-indexes-no-size" tone="info">
          {list.sizeUnavailable}
        </Notice>
      )}
      {!isSearch && list.useUnavailable && (
        <Notice testId="mongo-indexes-no-use" tone="info">
          {list.useUnavailable}
        </Notice>
      )}
    </>
  );
}

function NoList({
  connectionId,
  read: { isConnected, error, reload }
}: {
  readonly connectionId: string;
  readonly read: MongoIndexes;
}) {
  if (!isConnected) {
    return (
      <CentredMessage testId="mongo-indexes-disconnected" title="Not connected">
        <ConnectButton connectionId={connectionId} />
      </CentredMessage>
    );
  }
  if (error) {
    return (
      <CentredMessage testId="mongo-indexes-error" title="The indexes could not be read">
        <p role="alert" className="text-error m-0 max-w-xl break-words">
          {error}
        </p>
        <Button variant="secondary" size="sm" onClick={reload}>
          Retry
        </Button>
      </CentredMessage>
    );
  }
  return (
    <div className="flex h-full items-center justify-center" data-testid="mongo-indexes-loading">
      <LogoLoader size="md" />
    </div>
  );
}
