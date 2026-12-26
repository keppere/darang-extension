// ──────────────────────────────────────────────
// Value pane for the Redis key browser: typed viewers (R3) and, unless the connection is read-only, the per-type
// editors, new entries, TTL, rename and delete (R4). Every write is checked in the worker against what this pane
// loaded, so a conflict reloads the key and says so.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { Clock, Copy, PenLine, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Badge, Button, LogoLoader, SegmentedControl, VirtualTree } from '@host/renderer/ui';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';
import type {
  RedisBytes,
  RedisFieldValue,
  RedisValuePage
} from '@ext/dialect-redis/shared/redisKeys';
import {
  countLoadedValueEntries,
  decodeBase64Bytes,
  formatRedisByteSize,
  formatRedisHexDump,
  formatRedisTtl,
  valuePageNextCursor
} from './redisKeysFormat';
import type { RedisKeyValueState } from './useRedisKeyValue';
import type { RedisKeyEdits } from './useRedisKeyEdits';
import { RedisEntryDialog } from './RedisEditDialogs';
import { editFormFor, type RedisValueEntry } from './redisEntryActions';
import { useValuePaneActions } from './useValuePaneActions';
import { prettyJsonText } from '@ext/dialect-redis/shared/redisJsonText';
import { RedisOtherValue } from './RedisJsonViewer';
import { RedisStreamTools } from './RedisStreamTools';

const log = rootLog.child('redis-keys');

type StringViewMode = 'text' | 'json' | 'hex';

const STRING_MODES = [
  { value: 'text' as const, label: 'Text' },
  { value: 'json' as const, label: 'JSON' },
  { value: 'hex' as const, label: 'Hex' }
];

function copyText(text: string): void {
  void bestEffort(() => navigator.clipboard.writeText(text), 'copy to clipboard', log);
}

interface StringViewerProps {
  readonly value: RedisBytes;
  readonly totalBytes: string;
  readonly truncated: boolean;
  readonly editable: boolean;
  readonly onEdit: () => void;
}

function StringViewer({ value, totalBytes, truncated, editable, onEdit }: StringViewerProps) {
  const [mode, setMode] = useState<StringViewMode>('text');

  const prettyJson = useMemo(
    () => (mode === 'json' && value.isUtf8 ? prettyJsonText(value.display) : null),
    [mode, value.isUtf8, value.display]
  );

  const hexDump = useMemo(
    () => (mode === 'hex' ? formatRedisHexDump(decodeBase64Bytes(value.bytes)) : null),
    [mode, value.bytes]
  );

  const body = (() => {
    if (mode === 'json') {
      return prettyJson !== null ? (
        <pre
          data-testid="redis-value-json"
          className="text-text-primary bg-bg-app border-border min-h-0 flex-1 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre"
        >
          {prettyJson}
        </pre>
      ) : (
        <div
          data-testid="redis-value-json"
          className="text-text-muted border-border bg-bg-app rounded-md border p-3 text-xs"
        >
          not JSON
        </div>
      );
    }

    if (mode === 'hex') {
      return (
        <pre
          data-testid="redis-value-hex"
          className="text-text-primary bg-bg-app border-border min-h-0 flex-1 overflow-auto rounded-md border p-3 font-mono text-xs whitespace-pre"
        >
          {hexDump}
        </pre>
      );
    }

    return (
      <div className="flex min-h-0 flex-1 flex-col gap-2">
        {!value.isUtf8 && (
          <div>
            <Badge variant="warning">binary (non-UTF-8)</Badge>
          </div>
        )}
        <pre
          data-testid="redis-value-text"
          className="text-text-primary bg-bg-app border-border min-h-0 flex-1 overflow-auto rounded-md border p-3 font-mono text-xs break-all whitespace-pre-wrap"
        >
          {value.display}
        </pre>
      </div>
    );
  })();

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-3">
      <div className="flex items-center justify-between gap-2">
        <div data-testid="redis-value-mode">
          <SegmentedControl
            size="sm"
            ariaLabel="String view format"
            value={mode}
            onChange={setMode}
            options={STRING_MODES}
          />
        </div>
        <div className="flex items-center gap-2">
          {editable && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-value-edit"
              disabled={truncated}
              title={truncated ? 'Values over 1 MB are read-only here' : undefined}
              onClick={onEdit}
            >
              <Pencil size={12} aria-hidden="true" />
              Edit
            </Button>
          )}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => copyText(value.display)}
          >
            <Copy size={12} aria-hidden="true" />
            Copy value
          </Button>
        </div>
      </div>
      {truncated && (
        <div
          data-testid="redis-value-truncated"
          className="border-status-warning bg-bg-elevated text-status-warning rounded-md border px-2.5 py-1.5 text-xs"
        >
          showing the first 1 MB of {formatRedisByteSize(totalBytes)}
        </div>
      )}
      {body}
    </div>
  );
}

interface CollectionRow {
  readonly id: string;
  readonly colA: string;
  readonly colB?: string;
  readonly isBinary?: boolean;
  readonly copyValue: string;
  readonly entry: RedisValueEntry;
}

function formatStreamFields(fields: readonly RedisFieldValue[]): string {
  return fields.map(entry => `${entry.field.display}=${entry.value.display}`).join(' ');
}

function toCollectionRows(
  page: RedisValuePage
): { headerA: string; headerB?: string; rows: CollectionRow[]; length: string } | null {
  switch (page.type) {
    case 'hash':
      return {
        headerA: 'Field',
        headerB: 'Value',
        length: page.length,
        rows: page.entries.map((entry, idx) => ({
          id: `h-${idx}-${entry.field.bytes}`,
          colA: entry.field.display,
          colB: entry.value.display,
          isBinary: !entry.field.isUtf8 || !entry.value.isUtf8,
          copyValue: entry.value.display,
          entry: { type: 'hash', field: entry.field, value: entry.value }
        }))
      };
    case 'list':
      return {
        headerA: 'Index',
        headerB: 'Value',
        length: page.length,
        rows: page.items.map(item => ({
          id: `l-${item.index}`,
          colA: item.index,
          colB: item.value.display,
          isBinary: !item.value.isUtf8,
          copyValue: item.value.display,
          entry: { type: 'list', index: item.index, value: item.value }
        }))
      };
    case 'set':
      return {
        headerA: 'Member',
        length: page.length,
        rows: page.members.map((member, idx) => ({
          id: `s-${idx}-${member.bytes}`,
          colA: member.display,
          isBinary: !member.isUtf8,
          copyValue: member.display,
          entry: { type: 'set', member }
        }))
      };
    case 'zset':
      return {
        headerA: 'Member',
        headerB: 'Score',
        length: page.length,
        rows: page.members.map((entry, idx) => ({
          id: `z-${idx}-${entry.member.bytes}`,
          colA: entry.member.display,
          colB: entry.score,
          isBinary: !entry.member.isUtf8,
          copyValue: entry.member.display,
          entry: { type: 'zset', member: entry.member, score: entry.score }
        }))
      };
    case 'stream':
      return {
        headerA: 'ID',
        headerB: 'Fields',
        length: page.length,
        rows: page.entries.map(entry => {
          const pairs = formatStreamFields(entry.fields);
          return {
            id: `x-${entry.id}`,
            colA: entry.id,
            colB: pairs,
            copyValue: pairs,
            entry: { type: 'stream', id: entry.id }
          };
        })
      };
    case 'string':
    case 'missing':
    case 'other':
      return null;
  }
}

interface CollectionViewerProps {
  readonly page: RedisValuePage;
  readonly isVisible: boolean;
  readonly loadingMore: boolean;
  readonly loadMoreError: string | null;
  readonly onLoadMore: () => void;
  readonly editable: boolean;
  readonly onEditEntry: (entry: RedisValueEntry) => void;
  readonly onDeleteEntry: (entry: RedisValueEntry) => void;
  readonly onAdd: () => void;
}

function CollectionViewer({
  page,
  isVisible,
  loadingMore,
  loadMoreError,
  onLoadMore,
  editable,
  onEditEntry,
  onDeleteEntry,
  onAdd
}: CollectionViewerProps) {
  const model = toCollectionRows(page);
  if (!model) return null;
  const loaded = countLoadedValueEntries(page);
  const nextCursor = valuePageNextCursor(page);
  const twoCols = model.headerB !== undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <VirtualTree
        rows={model.rows}
        getRowId={row => row.id}
        isVisible={isVisible}
        estimateRowSize={() => 30}
        className="min-h-0 flex-1 overflow-y-auto"
        header={
          <div className="border-border bg-bg-surface text-text-secondary sticky top-0 z-10 flex items-center gap-2 border-b px-3 py-1.5 text-xs font-semibold">
            <span className={twoCols ? 'w-2/5 max-w-56 shrink-0' : 'min-w-0 flex-1'}>
              {model.headerA}
            </span>
            {twoCols && <span className="min-w-0 flex-1">{model.headerB}</span>}
            <span className={editable ? 'w-24 shrink-0' : 'w-8 shrink-0'} />
          </div>
        }
        renderRow={row => (
          <div
            data-testid="redis-value-row"
            className="border-border-subtle hover:bg-bg-hover flex items-center gap-2 border-b px-3 py-1.5 font-mono text-xs"
          >
            <span
              className={`text-text-primary min-w-0 truncate ${twoCols ? 'w-2/5 max-w-56 shrink-0' : 'flex-1'}`}
              title={row.colA}
            >
              {row.colA}
            </span>
            {twoCols && (
              <span className="text-text-primary min-w-0 flex-1 truncate" title={row.colB}>
                {row.colB}
              </span>
            )}
            {row.isBinary && (
              <Badge variant="warning" className="shrink-0">
                binary
              </Badge>
            )}
            {editable && editFormFor(row.entry) !== null && (
              <Button
                type="button"
                variant="icon"
                size="sm"
                title="Edit"
                aria-label="Edit"
                data-testid="redis-value-row-edit"
                onClick={() => onEditEntry(row.entry)}
                className="shrink-0"
              >
                <Pencil size={12} />
              </Button>
            )}
            {editable && (
              <Button
                type="button"
                variant="icon"
                size="sm"
                title="Delete"
                aria-label="Delete"
                data-testid="redis-value-row-delete"
                onClick={() => onDeleteEntry(row.entry)}
                className="shrink-0"
              >
                <Trash2 size={12} />
              </Button>
            )}
            <Button
              type="button"
              variant="icon"
              size="sm"
              title="Copy value"
              aria-label="Copy value"
              onClick={() => copyText(row.copyValue)}
              className="shrink-0"
            >
              <Copy size={12} />
            </Button>
          </div>
        )}
        emptyState={
          <div className="text-text-muted px-3 py-6 text-center text-xs">No entries.</div>
        }
      />
      <div className="border-border bg-bg-surface flex items-center justify-between gap-2 border-t px-3 py-2 text-xs">
        <span data-testid="redis-value-count" className="text-text-secondary">
          {loaded.toLocaleString()} of {model.length}
        </span>
        <div className="flex items-center gap-2">
          {editable && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-value-add"
              onClick={onAdd}
            >
              <Plus size={12} aria-hidden="true" />
              Add
            </Button>
          )}
          {loadMoreError && <span className="text-status-error">{loadMoreError}</span>}
          {nextCursor !== null && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-value-load-more"
              loading={loadingMore}
              onClick={onLoadMore}
            >
              Load more
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface RedisValueViewerProps {
  readonly selectedKey: RedisBytes | null;
  readonly state: RedisKeyValueState;
  readonly isVisible: boolean;
  readonly onLoadMore: () => void;
  readonly onReload: () => void;
  /** The tab's writes; absent or `readOnly`: the pane only views. */
  readonly edits?: RedisKeyEdits;
  readonly readOnly?: boolean;
  /** The selected key now has this name (the key list should follow). */
  readonly onKeyRenamed?: (key: RedisBytes) => void;
  /** The selected key was deleted. */
  readonly onKeyDeleted?: () => void;
  /** Where the key lives: given, a stream key also gets the stream tools (R8) and a JSON key its editor (R11). */
  readonly streamTarget?: { readonly connectionId: string; readonly database: number };
}

export function RedisValueViewer(props: RedisValueViewerProps) {
  if (!props.selectedKey) {
    return (
      <div
        data-testid="redis-value-pane"
        className="text-text-muted flex h-full flex-1 items-center justify-center p-6 text-sm"
      >
        Select a key to view its value.
      </div>
    );
  }
  return <KeyValuePane key={props.selectedKey.bytes} {...props} selectedKey={props.selectedKey} />;
}

type CollectionPage = Extract<
  RedisValuePage,
  { type: 'hash' | 'list' | 'set' | 'zset' | 'stream' }
>;

function isCollection(page: RedisValuePage): page is CollectionPage {
  return (
    page.type === 'hash' ||
    page.type === 'list' ||
    page.type === 'set' ||
    page.type === 'zset' ||
    page.type === 'stream'
  );
}

function PaneLoader() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <LogoLoader size="sm" />
    </div>
  );
}

interface KeyActionsProps {
  readonly busy: boolean;
  readonly onTtl: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
}

/** The selected key's TTL, rename and delete buttons (R4). */
function KeyActions({ busy, onTtl, onRename, onDelete }: KeyActionsProps) {
  const actions = [
    { id: 'ttl', title: 'Set TTL', icon: <Clock size={13} />, onClick: onTtl },
    { id: 'rename', title: 'Rename key', icon: <PenLine size={13} />, onClick: onRename },
    { id: 'delete', title: 'Delete key', icon: <Trash2 size={13} />, onClick: onDelete }
  ];
  return (
    <>
      {actions.map(action => (
        <Button
          key={action.id}
          type="button"
          variant="icon"
          size="sm"
          title={action.title}
          aria-label={action.title}
          data-testid={`redis-key-${action.id}`}
          disabled={busy}
          onClick={action.onClick}
        >
          {action.icon}
        </Button>
      ))}
    </>
  );
}

function KeyValuePane({
  selectedKey,
  state,
  isVisible,
  onLoadMore,
  onReload,
  edits,
  readOnly = false,
  onKeyRenamed,
  onKeyDeleted,
  streamTarget
}: RedisValueViewerProps & { readonly selectedKey: RedisBytes }) {
  const info = state.info;
  const value = state.value;
  const editable = edits !== undefined && !readOnly && state.status === 'ready';
  // A stream key gets the stream tools (R8); they stay mounted while the key reloads, so a trim's notice stays.
  const streamTools =
    streamTarget !== undefined && info?.type === 'stream' && state.status !== 'error';
  const {
    openForm,
    submitForm,
    closeForm,
    editString,
    editEntry,
    addEntry,
    deleteEntry,
    changeTtl,
    renameKey,
    deleteKey
  } = useValuePaneActions({
    selectedKey,
    info,
    value,
    edits,
    onReload,
    onKeyRenamed,
    onKeyDeleted
  });

  const collection =
    state.status === 'ready' && value && isCollection(value) ? (
      <CollectionViewer
        page={value}
        isVisible={isVisible}
        loadingMore={state.loadingMore}
        loadMoreError={state.loadMoreError}
        onLoadMore={onLoadMore}
        editable={editable}
        onEditEntry={editEntry}
        onDeleteEntry={entry => void deleteEntry(entry)}
        onAdd={addEntry}
      />
    ) : null;

  return (
    <div data-testid="redis-value-pane" className="bg-bg-app flex h-full min-w-0 flex-1 flex-col">
      <div
        data-testid="redis-value-header"
        className="border-border bg-bg-surface flex flex-col gap-2 border-b px-3 py-2.5"
      >
        <div className="flex items-center gap-2">
          <span
            className="text-text-primary min-w-0 flex-1 truncate font-mono text-sm font-semibold"
            title={selectedKey.display}
          >
            {selectedKey.display}
          </span>
          {!selectedKey.isUtf8 && <Badge variant="warning">binary</Badge>}
          <Button
            type="button"
            variant="icon"
            size="sm"
            title="Copy key name"
            aria-label="Copy key name"
            onClick={() => copyText(selectedKey.display)}
          >
            <Copy size={13} />
          </Button>
          <Button
            type="button"
            variant="icon"
            size="sm"
            title="Reload key"
            aria-label="Reload key"
            onClick={onReload}
          >
            <RefreshCw
              size={13}
              className={state.status === 'loading' ? 'animate-spin' : undefined}
            />
          </Button>
          {editable && (
            <KeyActions
              busy={edits?.busy ?? false}
              onTtl={changeTtl}
              onRename={renameKey}
              onDelete={() => void deleteKey()}
            />
          )}
        </div>

        {info && (
          <div className="text-text-secondary flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
            <span data-testid="redis-value-type">
              Type: <strong className="text-text-primary font-mono">{info.type}</strong>
            </span>
            <span data-testid="redis-value-ttl">
              TTL:{' '}
              <strong className="text-text-primary font-mono">{formatRedisTtl(info.ttlMs)}</strong>
            </span>
            <span data-testid="redis-value-memory">
              Memory:{' '}
              <strong className="text-text-primary font-mono">
                {formatRedisByteSize(info.memoryBytes)}
              </strong>
            </span>
            <span data-testid="redis-value-encoding">
              Encoding:{' '}
              <strong className="text-text-primary font-mono">{info.encoding ?? 'n/a'}</strong>
            </span>
            <span data-testid="redis-value-length">
              Length:{' '}
              <strong className="text-text-primary font-mono">{info.length ?? 'n/a'}</strong>
            </span>
          </div>
        )}
      </div>

      {edits?.error && !openForm && (
        <div
          data-testid="redis-edit-banner"
          className="border-status-error bg-bg-elevated text-status-error flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
        >
          <span>{edits.error}</span>
          <Button type="button" variant="secondary" size="sm" onClick={edits.clearError}>
            Dismiss
          </Button>
        </div>
      )}

      {openForm && (
        <RedisEntryDialog
          title={openForm.form.title}
          submitLabel={openForm.form.submitLabel}
          isOutdated={openForm.isOutdated}
          fields={openForm.form.fields}
          busy={edits?.busy ?? false}
          error={edits?.error ?? null}
          onSubmit={values => void submitForm(values)}
          onClose={closeForm}
        />
      )}

      {state.status === 'loading' && !streamTools && <PaneLoader />}

      {state.status === 'error' && state.error && (
        <div className="flex flex-1 items-center justify-center p-6">
          <div className="border-status-error bg-bg-elevated text-status-error flex flex-col items-center gap-3 rounded-md border px-4 py-3 text-xs">
            <span>{state.error}</span>
            <Button type="button" variant="secondary" size="sm" onClick={onReload}>
              Retry
            </Button>
          </div>
        </div>
      )}

      {state.status === 'ready' && value && value.type === 'string' && (
        <StringViewer
          key={selectedKey.bytes}
          value={value.value}
          totalBytes={value.totalBytes}
          truncated={value.truncated}
          editable={editable}
          onEdit={editString}
        />
      )}

      {streamTools && streamTarget && (
        <RedisStreamTools
          target={{ ...streamTarget, key: selectedKey.bytes }}
          editable={!readOnly && edits !== undefined}
          entries={collection ?? <PaneLoader />}
          onEntriesChanged={onReload}
        />
      )}

      {!streamTools && collection}

      {state.status === 'ready' && value && value.type === 'missing' && (
        <div
          data-testid="redis-value-missing"
          className="text-text-secondary flex flex-1 flex-col items-center justify-center gap-3 p-6 text-sm"
        >
          <span>This key no longer exists.</span>
          <Button type="button" variant="secondary" size="sm" onClick={onReload}>
            Reload
          </Button>
        </div>
      )}

      {state.status === 'ready' && value && value.type === 'other' && (
        <RedisOtherValue
          redisType={value.redisType}
          target={streamTarget ? { ...streamTarget, key: selectedKey.bytes } : undefined}
          editable={!readOnly && edits !== undefined}
          onKeyChanged={onKeyDeleted ?? onReload}
        />
      )}
    </div>
  );
}
