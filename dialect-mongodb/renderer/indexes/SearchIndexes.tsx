// ──────────────────────────────────────────────
// The Search and Vector Search indexes of a collection, below its own indexes. Nothing shows on a server without Search.
// ──────────────────────────────────────────────

import { useState, type ComponentProps } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Badge, Button } from '@host/renderer/ui';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoSearchIndex, SearchIndexKind } from '@ext/dialect-mongodb/shared/searchIndexOps';
import { errorMessage } from '@shared/utils/errors';
import type { MongoCollectionRef } from '../collectionTabs';
import { Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import { SearchIndexDialog } from './SearchIndexDialog';
import type { SearchIndexesState } from './useSearchIndexes';

const HEADINGS = ['Name', 'Type', 'Status', 'Documents', 'Definition'];

const KIND_LABELS: Readonly<Record<SearchIndexKind, string>> = {
  search: 'Search',
  vectorSearch: 'Vector Search'
};

interface StatusLook {
  readonly label: string;
  readonly variant: ComponentProps<typeof Badge>['variant'];
}

const STATUS_LOOKS: ReadonlyMap<string, StatusLook> = new Map([
  ['PENDING', { label: 'waiting to be built', variant: 'warning' }],
  ['BUILDING', { label: 'building', variant: 'warning' }],
  ['READY', { label: 'ready', variant: 'success' }],
  ['STALE', { label: 'out of date', variant: 'warning' }],
  ['FAILED', { label: 'failed', variant: 'error' }],
  ['DELETING', { label: 'being dropped', variant: 'warning' }]
]);

export function SearchIndexes({
  target,
  isConnected,
  search: { answer, error, reload }
}: {
  readonly target: MongoCollectionRef;
  readonly isConnected: boolean;
  readonly search: SearchIndexesState;
}) {
  const { connectionId, database, collection } = target;
  const [editing, setEditing] = useState<'new' | MongoSearchIndex>();
  const [dropping, setDropping] = useState<string>();
  const [unknown, setUnknown] = useState<string>();
  if (answer?.kind !== 'listed') {
    return error ? <SearchError error={error} /> : null;
  }
  const { indexes } = answer;
  const changeRefusal = isConnected ? answer.changeRefusal : 'Not connected';

  const drop = async ({ name }: MongoSearchIndex) => {
    const isConfirmed = await hostDialogs.confirm({
      title: 'Drop Search Index',
      message:
        `Drop search index "${name}" of "${database}.${collection}"? ` +
        'Searches that use it then find nothing, without an error.',
      confirmText: 'Drop',
      isDangerous: true
    });
    if (!isConfirmed) return;
    setDropping(name);
    setUnknown(undefined);
    try {
      const request = { database, collection, index: name };
      const outcome = await callMongo(connectionId, 'mongo.dropSearchIndex', request);
      if (outcome.kind === 'failed') throw new Error(outcome.message);
      if (outcome.kind === 'unknown') setUnknown(outcome.message);
    } catch (err) {
      await hostDialogs.alert({ title: 'Error', message: errorMessage(err) });
    } finally {
      setDropping(undefined);
      reload();
    }
  };

  return (
    <section
      data-testid="mongo-search-indexes"
      aria-label="Search indexes"
      className="border-border-subtle mt-6 border-t"
    >
      <div className="flex items-center gap-2 px-3 py-1.5">
        <h3 className="text-text-primary m-0 text-sm font-semibold">Search indexes</h3>
        <Button
          variant="secondary"
          size="sm"
          className="ml-auto"
          data-testid="mongo-search-index-new"
          disabled={changeRefusal !== undefined}
          title={changeRefusal}
          onClick={() => setEditing('new')}
        >
          <Plus size={13} aria-hidden="true" />
          New Search Index
        </Button>
      </div>
      {error && <SearchError error={error} />}
      {unknown && (
        <Notice testId="mongo-search-index-unknown" tone="warning">
          {unknown}
        </Notice>
      )}
      {indexes.length === 0 ? (
        <p
          data-testid="mongo-search-indexes-empty"
          className="text-text-secondary m-0 px-3 pb-3 text-xs"
        >
          No search indexes. $search, $searchMeta and $vectorSearch need one.
        </p>
      ) : (
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="text-text-muted border-border-subtle border-b">
              {HEADINGS.map(heading => (
                <th key={heading} scope="col" className="px-3 py-1 font-normal">
                  {heading}
                </th>
              ))}
              <th scope="col" className="w-20 px-3 py-1">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {indexes.map(index => (
              <SearchIndexRow
                key={index.name}
                index={index}
                refusal={changeRefusal}
                isChanging={dropping !== undefined}
                onEdit={() => setEditing(index)}
                onDrop={() => void drop(index)}
              />
            ))}
          </tbody>
        </table>
      )}
      {editing && (
        <SearchIndexDialog
          target={target}
          index={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(undefined)}
          onSent={outcome => {
            setEditing(undefined);
            setUnknown(outcome.kind === 'unknown' ? outcome.message : undefined);
            reload();
          }}
        />
      )}
    </section>
  );
}

function SearchError({ error }: { readonly error: string }) {
  return (
    <Notice testId="mongo-search-indexes-error" tone="error">
      The search indexes could not be read: {error}
    </Notice>
  );
}

function SearchIndexRow({
  index: { name, kind, status, isQueryable, documentCount, definitionEjson, message },
  refusal,
  isChanging,
  onEdit,
  onDrop
}: {
  readonly index: MongoSearchIndex;
  readonly refusal: string | undefined;
  readonly isChanging: boolean;
  readonly onEdit: () => void;
  readonly onDrop: () => void;
}) {
  const { label, variant } = STATUS_LOOKS.get(status) ?? {
    label: status.toLowerCase(),
    variant: 'info'
  };
  const definition = shellText(readEjson(definitionEjson));
  return (
    <tr
      data-testid="mongo-search-index"
      data-index={name}
      data-status={status}
      className="border-border-subtle hover:bg-bg-hover border-b align-top"
    >
      <td className="text-text-primary max-w-64 min-w-40 px-3 py-2 font-mono wrap-anywhere">
        {name}
      </td>
      <td className="text-text-secondary px-3 py-2 whitespace-nowrap">{KIND_LABELS[kind]}</td>
      <td className="px-3 py-2">
        <Badge variant={variant}>{label}</Badge>
        {isQueryable && status !== 'READY' && (
          <div className="text-text-secondary mt-1">Searches still use the version before.</div>
        )}
        {message && <div className="text-error mt-1 max-w-80 wrap-anywhere">{message}</div>}
      </td>
      <td className="text-text-secondary px-3 py-2 whitespace-nowrap tabular-nums">
        {documentCount === undefined ? '–' : documentCount.toLocaleString('en-US')}
      </td>
      <td className="px-3 py-2">
        <code
          className="text-text-secondary line-clamp-2 max-w-80 font-mono wrap-anywhere"
          title={definition}
        >
          {definition}
        </code>
      </td>
      <td className="px-3 py-1">
        {/* A disabled button shows no tooltip of its own. */}
        <div className="flex justify-end gap-1" title={refusal}>
          <Button
            variant="icon"
            size="sm"
            aria-label={`Edit search index ${name}`}
            title={refusal ? undefined : `Edit search index ${name}`}
            data-testid="mongo-search-index-edit"
            disabled={isChanging || refusal !== undefined || status === 'DELETING'}
            onClick={onEdit}
          >
            <Pencil size={13} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            aria-label={`Drop search index ${name}`}
            title={refusal ? undefined : `Drop search index ${name}`}
            data-testid="mongo-search-index-drop"
            disabled={isChanging || refusal !== undefined}
            onClick={onDrop}
          >
            <Trash2 size={13} />
          </Button>
        </div>
      </td>
    </tr>
  );
}
