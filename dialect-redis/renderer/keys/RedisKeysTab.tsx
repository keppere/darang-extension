// ──────────────────────────────────────────────
// `redis-keys` tab view: the key table, its header, and the drawer with one key's detail.
// ──────────────────────────────────────────────

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent
} from 'react';
import type { AbcGridRef } from '@host/renderer/grid';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Button, ResultDrawer } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import type { RedisNewKeyValue } from '@ext/dialect-redis/shared/redisEdits';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { confirmAndDeleteKeys } from './deleteKeys';
import { useDraftRecords } from './detail/redisDrafts.store';
import { RedisKeyDetail } from './detail/RedisKeyDetail';
import type { RedisKeyRow } from './list/keyColumns';
import { RedisKeysHeader } from './list/RedisKeysHeader';
import { RedisKeysTable } from './list/RedisKeysTable';
import type { RedisKeyQuery } from './list/redisKeyListReducer';
import { useRedisKeyList } from './list/useRedisKeyList';
import { RedisConnectGate } from './RedisConnectGate';
import { redisBytesFromBase64 } from './redisEditBytes';
import { onKeyChange, type RedisKeyChange } from './redisKeyChanges';
import { openRedisKeyTab } from './redisKeysTabs';
import { keepKeysView, readKeysView } from './redisKeysView';
import { RedisNewKeyDialog } from './RedisNewKeyDialog';
import { useRedisKeyWrites } from './useRedisKeyWrites';
import { useRedisModuleFeatures } from './useRedisModuleFeatures';

const DRAWER_WIDTH = 520;
/** The drawer's share of a narrow tab: the names beside it stay in reach. */
const DRAWER_SHARE = 0.6;

/** The width the drawer opens with, for the element that `measure` is the ref of. The user can drag it from there. */
function useDrawerWidth() {
  const [width, setWidth] = useState(DRAWER_WIDTH);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      // A tab that is not shown has no width.
      if (contentRect.width === 0) return;
      setWidth(Math.min(DRAWER_WIDTH, Math.round(contentRect.width * DRAWER_SHARE)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [width, measure] as const;
}

const EVERY_KEY: RedisKeyQuery = { search: { mode: 'name', text: '', type: '' }, sort: null };

export function RedisKeysTab(props: TabViewProps<'redis-keys'>) {
  return (
    <RedisConnectGate connectionId={props.payload.connectionId} purpose="see its keys">
      <RedisKeyBrowser {...props} />
    </RedisConnectGate>
  );
}

/** An Escape that closes a menu, a dialog or an open cell is not for the drawer, which hears every one. */
function isForSomethingElse(target: EventTarget, root: HTMLElement): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return !root.contains(target) || target.closest('.abc-grid-cell-editing') !== null;
}

function RedisKeyBrowser({ tabId, payload }: TabViewProps<'redis-keys'>) {
  const { connectionId, database } = payload;
  const isReadOnly = payload.readOnly === true;
  const source = useMemo(() => ({ connectionId, database }), [connectionId, database]);

  const [restored] = useState(() => readKeysView(tabId));
  const { state, dispatch, reloadRow } = useRedisKeyList(source, restored?.query ?? EVERY_KEY);
  const [openKey, setOpenKey] = useState<RedisBytes | null>(restored?.openKey ?? null);
  const { query } = state;
  useEffect(() => keepKeysView(tabId, { query, openKey }), [tabId, query, openKey]);

  const features = useRedisModuleFeatures(connectionId);
  // Search indexes hold the keys of database 0 only.
  const canSearchContent =
    database === 0 &&
    features !== null &&
    features.searchList &&
    features.searchInfo &&
    features.search;
  const gridRef = useRef<AbcGridRef>(null);
  const isEscapeTaken = useRef(false);
  const [drawerWidth, measureTable] = useDrawerWidth();

  const records = useDraftRecords();
  const drafts = useMemo(
    () =>
      new Map(
        Object.values(records)
          .filter(
            ({ target }) => target.connectionId === connectionId && target.database === database
          )
          .map(record => [record.target.key.bytes, record])
      ),
    [records, connectionId, database]
  );

  const showChange = (key: RedisBytes, previousKey?: RedisBytes) => {
    // Only the index can tell a document's fields, and whether it still matches.
    if (query.search.mode === 'content') dispatch({ type: 'refresh' });
    else void reloadRow(key, previousKey?.bytes);
  };
  const handleKeyChange = useEffectEvent((change: RedisKeyChange) => {
    if (change.connectionId !== connectionId || change.database !== database) return;
    if (change.kind === 'deleted') {
      const gone = change.keys.map(key => key.bytes);
      dispatch({ type: 'rowsRemoved', keys: gone });
      if (openKey && gone.includes(openKey.bytes)) setOpenKey(null);
      return;
    }
    if (state.rows.some(({ key }) => key.bytes === change.previousKey.bytes)) {
      showChange(change.key, change.previousKey);
    }
    if (openKey?.bytes === change.previousKey.bytes) setOpenKey(change.key);
  });
  useEffect(() => onKeyChange(change => handleKeyChange(change)), []);

  const closeDrawer = useCallback(() => {
    setOpenKey(null);
    gridRef.current?.focus();
  }, []);
  const closeOnEscape = useCallback(() => {
    if (!isEscapeTaken.current) closeDrawer();
    isEscapeTaken.current = false;
  }, [closeDrawer]);
  const noteEscape = (event: KeyboardEvent<HTMLElement>) => {
    isEscapeTaken.current =
      event.key === 'Escape' && isForSomethingElse(event.target, event.currentTarget);
  };

  const openInTab = (key: RedisBytes, type: string) => {
    setOpenKey(null);
    openRedisKeyTab({ connectionId, database, readOnly: isReadOnly, key, type });
  };
  const deleteRows = async (rows: readonly RedisKeyRow[]) => {
    const message = await confirmAndDeleteKeys(
      source,
      rows.map(({ key }) => key)
    );
    if (message !== undefined) dispatch({ type: 'rowsFailed', message });
  };

  const writes = useRedisKeyWrites(connectionId, database);
  const [isCreating, setIsCreating] = useState(false);
  const closeNewKey = () => {
    setIsCreating(false);
    writes.clearFailure();
  };
  const createKey = async (name: string, value: RedisNewKeyValue, ttlMs?: string) => {
    const { ok } = await writes.createKey(name, value, ttlMs);
    if (!ok) return;
    closeNewKey();
    const key = redisBytesFromBase64(name);
    setOpenKey(key);
    showChange(key);
  };

  const openType = state.rows.find(({ key }) => key.bytes === openKey?.bytes)?.details.type ?? '';
  return (
    <div
      data-testid="redis-keys-tab"
      className="bg-bg-app relative flex h-full min-h-0 w-full flex-col"
      onKeyDownCapture={noteEscape}
    >
      <RedisKeysHeader
        connectionId={connectionId}
        search={query.search}
        canSearchContent={canSearchContent}
        onSearch={search => dispatch({ type: 'search', search })}
        onEnterTable={() => gridRef.current?.focus()}
        onNewKey={isReadOnly ? undefined : () => setIsCreating(true)}
      />
      {state.restartedNodes > 0 && (
        <div data-testid="redis-keys-restarted" className="text-warning px-3 py-1 text-xs">
          A cluster node failed over during the scan, so its keys were scanned again from the start.
        </div>
      )}
      {state.error && (
        <div
          role="alert"
          data-testid="redis-keys-error"
          className="border-error bg-error-muted text-error flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
        >
          <span className="min-w-0 flex-1 break-words">{state.error}</span>
          <Button size="sm" variant="secondary" onClick={() => dispatch({ type: 'refresh' })}>
            Try again
          </Button>
        </div>
      )}
      <div ref={measureTable} className="relative flex min-h-0 flex-1 flex-col">
        <RedisKeysTable
          gridRef={gridRef}
          state={state}
          dispatch={dispatch}
          drafts={drafts}
          onSelect={row => {
            if (openKey) setOpenKey(row.key);
          }}
          onOpen={row => setOpenKey(row.key)}
          onOpenInTab={row => openInTab(row.key, row.details.type ?? '')}
          onCopyName={row => void writeHostClipboardText(row.key.display)}
          onDelete={isReadOnly ? undefined : rows => void deleteRows(rows)}
        />
        <ResultDrawer isOpen={openKey !== null} onClose={closeOnEscape} width={drawerWidth}>
          {openKey && (
            <RedisKeyDetail
              key={openKey.bytes}
              tabId={tabId}
              target={{ connectionId, database, key: openKey }}
              isReadOnly={isReadOnly}
              onOpenInTab={() => openInTab(openKey, openType)}
              onClose={closeDrawer}
            />
          )}
        </ResultDrawer>
      </div>
      {isCreating && (
        <RedisNewKeyDialog
          busy={writes.isBusy}
          error={writes.failure?.message ?? null}
          onSubmit={(name, value, ttlMs) => void createKey(name, value, ttlMs)}
          onClose={closeNewKey}
        />
      )}
    </div>
  );
}
