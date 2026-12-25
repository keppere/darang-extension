// ──────────────────────────────────────────────
// The Indexes tab of a collection: what each index is on, its options, size and use, with New, Hide and Drop.
// ──────────────────────────────────────────────

import { useState } from 'react';
import { Eye, EyeOff, ListOrdered, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, LogoLoader } from '@host/renderer/ui';
import type { MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { errorMessage } from '@shared/utils/errors';
import { CentredMessage, ConnectButton, Notice } from '../documents/DocumentsNotices';
import { callMongo } from '../mongo.api';
import { IndexRow } from './IndexRow';
import { NewIndexDialog } from './NewIndexDialog';
import { SearchIndexes } from './SearchIndexes';
import { useMongoIndexes } from './useMongoIndexes';
import { useSearchIndexes } from './useSearchIndexes';

const HEADINGS = ['Name', 'Keys', 'Options', 'Size', 'Used'];

export function MongoIndexesTab({ payload, isActive }: TabViewProps<'mongo-indexes'>) {
  const { connectionId, database, collection } = payload;
  const { list, error, isConnected, isLoading, reload } = useMongoIndexes(payload);
  const search = useSearchIndexes(payload, isActive);
  const [isCreating, setIsCreating] = useState(false);
  const [notice, setNotice] = useState<string>();
  /** The index a change runs on. */
  const [changing, setChanging] = useState<string>();
  const changeRefusal = isConnected ? list?.changeRefusal : 'Not connected';

  /** What `run` resolves to is shown above the list. */
  const change = async (index: MongoIndex, run: () => Promise<string | undefined>) => {
    setChanging(index.name);
    setNotice(undefined);
    try {
      setNotice(await run());
    } catch (err) {
      await hostDialogs.alert({ title: 'Index Not Changed', message: errorMessage(err) });
    } finally {
      setChanging(undefined);
      // Also after a failure: the index may be gone.
      reload();
    }
  };

  const toggleHidden = (index: MongoIndex) =>
    change(index, async () => {
      await callMongo(connectionId, 'mongo.setIndexHidden', {
        database,
        collection,
        index: index.name,
        isHidden: !index.isHidden
      });
      return undefined;
    });

  const drop = async (index: MongoIndex) => {
    const isConfirmed = await hostDialogs.confirm({
      title: 'Drop Index',
      message:
        `Drop index "${index.name}" of "${database}.${collection}"? Queries that use it get slower. ` +
        'Hiding it first shows what that does, without building it again.',
      confirmText: 'Drop',
      isDangerous: true
    });
    if (!isConfirmed) return;
    const target = { database, collection, index: index.name };
    await change(index, async () => {
      const { wasGone } = await callMongo(connectionId, 'mongo.dropIndex', target);
      return wasGone ? `The index "${index.name}" was already gone.` : undefined;
    });
  };

  return (
    <div data-testid="mongo-indexes-tab" className="bg-bg-app flex h-full min-h-0 flex-col">
      <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1.5">
        <ListOrdered size={14} className="text-accent shrink-0" aria-hidden="true" />
        <h2 className="text-text-primary m-0 min-w-0 truncate font-mono text-sm font-semibold">
          {database}.{collection}
        </h2>
        <div className="ml-auto flex shrink-0 items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-indexes-refresh"
            loading={isLoading && list !== undefined}
            disabled={!isConnected || isLoading}
            onClick={() => {
              reload();
              search.reload();
            }}
          >
            <RefreshCw size={13} aria-hidden="true" />
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            data-testid="mongo-indexes-new"
            disabled={!list || changeRefusal !== undefined}
            title={changeRefusal}
            onClick={() => setIsCreating(true)}
          >
            <Plus size={13} aria-hidden="true" />
            New Index
          </Button>
        </div>
      </div>
      {list && !isConnected && (
        <Notice testId="mongo-indexes-disconnected" tone="warning">
          Disconnected. These indexes were read before.
          <ConnectButton connectionId={connectionId} />
        </Notice>
      )}
      {list && error && (
        <Notice testId="mongo-indexes-error" tone="error">
          {error}
        </Notice>
      )}
      {notice && (
        <Notice testId="mongo-indexes-built" tone="info">
          {notice}
        </Notice>
      )}
      {isConnected && list?.changeRefusal && (
        <Notice testId="mongo-indexes-refusal" tone="info">
          {list.changeRefusal}
        </Notice>
      )}
      {list?.sizeUnavailable && (
        <Notice testId="mongo-indexes-no-size" tone="info">
          {list.sizeUnavailable}
        </Notice>
      )}
      {list?.useUnavailable && (
        <Notice testId="mongo-indexes-no-use" tone="info">
          {list.useUnavailable}
        </Notice>
      )}
      <div className="min-h-0 flex-1 overflow-auto" aria-busy={isLoading}>
        {list ? (
          <table className="w-full border-collapse text-left text-xs" data-testid="mongo-indexes">
            <thead className="bg-bg-app sticky top-0">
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
              {list.indexes.map(index => (
                <IndexRow key={index.name} index={index}>
                  <IndexActions
                    index={index}
                    refusal={changeRefusal ?? index.protection}
                    isChanging={changing !== undefined}
                    onToggleHidden={() => void toggleHidden(index)}
                    onDrop={() => void drop(index)}
                  />
                </IndexRow>
              ))}
            </tbody>
          </table>
        ) : (
          <NoList
            connectionId={connectionId}
            isConnected={isConnected}
            error={error}
            onRetry={reload}
          />
        )}
        {list && <SearchIndexes target={payload} isConnected={isConnected} search={search} />}
      </div>
      {isCreating && (
        <NewIndexDialog
          target={payload}
          onClose={() => setIsCreating(false)}
          onCreated={({ name, existed }) => {
            setIsCreating(false);
            setNotice(existed ? `The same index is there already: ${name}` : undefined);
            reload();
          }}
        />
      )}
    </div>
  );
}

function IndexActions({
  index: { name, isHidden },
  refusal,
  isChanging,
  onToggleHidden,
  onDrop
}: {
  readonly index: MongoIndex;
  readonly refusal: string | undefined;
  readonly isChanging: boolean;
  readonly onToggleHidden: () => void;
  readonly onDrop: () => void;
}) {
  const isDisabled = isChanging || refusal !== undefined;
  const hideLabel = `${isHidden ? 'Unhide' : 'Hide'} index ${name}`;
  return (
    // A disabled button shows no tooltip of its own.
    <div className="flex justify-end gap-1" title={refusal}>
      <Button
        variant="icon"
        size="sm"
        aria-label={hideLabel}
        title={
          refusal ? undefined : `${hideLabel}: the planner ${isHidden ? 'uses' : 'ignores'} it`
        }
        data-testid="mongo-index-hide"
        disabled={isDisabled}
        onClick={onToggleHidden}
      >
        {isHidden ? <Eye size={13} /> : <EyeOff size={13} />}
      </Button>
      <Button
        variant="icon"
        size="sm"
        aria-label={`Drop index ${name}`}
        title={refusal ? undefined : `Drop index ${name}`}
        data-testid="mongo-index-drop"
        disabled={isDisabled}
        onClick={onDrop}
      >
        <Trash2 size={13} />
      </Button>
    </div>
  );
}

function NoList({
  connectionId,
  isConnected,
  error,
  onRetry
}: {
  readonly connectionId: string;
  readonly isConnected: boolean;
  readonly error: string | undefined;
  readonly onRetry: () => void;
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
        <Button variant="secondary" size="sm" onClick={onRetry}>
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
