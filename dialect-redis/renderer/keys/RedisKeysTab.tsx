// ──────────────────────────────────────────────
// `redis-keys` tab view: split pane pairing the virtualized key tree and the read-only value viewer.
// ──────────────────────────────────────────────

import { useCallback, useEffect, useMemo, useState } from 'react';
import { errorMessage } from '@shared/utils/errors';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { updateTabPayload } from '@host/renderer/tabs';
import { connectHostConnection, useHostConnectionStatuses } from '@host/renderer/query';
import { Button } from '@host/renderer/ui';
import {
  DEFAULT_REDIS_KEY_DELIMITER,
  sanitizeRedisKeyDelimiter
} from '@ext/dialect-redis/shared/redisConfig';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { flattenKeyTree } from '@ext/dialect-redis/shared/redisKeyTree';
import { RedisKeyTreePane } from './RedisKeyTreePane';
import { RedisValueViewer } from './RedisValueViewer';
import { REDIS_KEYS_TAB_KIND } from './redisKeysTabKind';
import { readKeysViewState, saveKeysViewState } from './redisKeysViewState';
import { useIncrementalKeyTree, useRedisKeyScan, useRedisKeyTypes } from './useRedisKeyScan';
import { useRedisKeyValue } from './useRedisKeyValue';
import { useRedisKeyEdits } from './useRedisKeyEdits';
import { useRedisModuleFeatures } from './useRedisModuleFeatures';
import { RedisNewKeyDialog } from './RedisEditDialogs';
import { redisBytesFromBase64 } from './redisEditBytes';
import type { RedisNewKeyValue } from '@ext/dialect-redis/shared/redisEdits';

/** A restored tab is drawn before its connection is open, and a scan sent then only fails. */
export function RedisKeysTab(props: TabViewProps<'redis-keys'>) {
  const { connectionId } = props.payload;
  const status = useHostConnectionStatuses()[connectionId];
  const [failure, setFailure] = useState<string>();
  // A connection the server dropped stays 'connected': the worker opens it again on the next request.
  if (status === 'connected') return <RedisKeyBrowser {...props} />;

  const connect = async () => {
    setFailure(undefined);
    try {
      const result = await connectHostConnection(connectionId);
      if (result.status !== 'connected') setFailure(result.error ?? 'Could not connect.');
    } catch (err) {
      setFailure(errorMessage(err));
    }
  };
  return (
    <div
      className="text-text-secondary flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs"
      data-testid="redis-keys-not-connected"
    >
      {status === 'connecting' ? (
        <span role="status">Connecting…</span>
      ) : (
        <>
          <span role={failure ? 'alert' : undefined}>
            {failure ?? 'Connect to the server to see its keys.'}
          </span>
          <Button size="sm" onClick={() => void connect()} data-testid="redis-keys-connect">
            Connect
          </Button>
        </>
      )}
    </div>
  );
}

function RedisKeyBrowser({ tabId, isActive, payload }: TabViewProps<'redis-keys'>) {
  const { connectionId, database } = payload;
  const readOnly = payload.readOnly === true;
  const delimiter = sanitizeRedisKeyDelimiter(payload.delimiter) ?? DEFAULT_REDIS_KEY_DELIMITER;

  const [restored] = useState(() => readKeysViewState(tabId));
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(
    () => restored?.expandedPaths ?? new Set()
  );
  const [selectedKey, setSelectedKey] = useState<RedisBytes | null>(restored?.selectedKey ?? null);

  const {
    state: scanState,
    startScan,
    loadMore,
    retry
  } = useRedisKeyScan(connectionId, database, restored);
  const { matchInput, typeFilter } = scanState;
  useEffect(() => {
    saveKeysViewState(tabId, { matchInput, typeFilter, expandedPaths, selectedKey });
  }, [tabId, matchInput, typeFilter, expandedPaths, selectedKey]);
  const tree = useIncrementalKeyTree(scanState.generation, scanState.batches, delimiter);

  const rows = useMemo(() => flattenKeyTree(tree, expandedPaths), [tree, expandedPaths]);
  const { keyTypes, reportVisibleKey } = useRedisKeyTypes(
    connectionId,
    database,
    scanState.generation
  );
  const {
    state: valueState,
    loadMore: loadMoreValue,
    reload: reloadValue
  } = useRedisKeyValue(connectionId, database, selectedKey);

  const edits = useRedisKeyEdits(connectionId, database);
  // Read which module commands the server has once per connection, so the navigator can drop the Search row
  // where the server has none (R11, decision Q6).
  useRedisModuleFeatures(connectionId);
  const streamTarget = useMemo(() => ({ connectionId, database }), [connectionId, database]);
  const [newKeyOpen, setNewKeyOpen] = useState(false);

  /** After a rename or create: the key list is scanned again, and the new key selected. */
  const handleKeyRenamed = useCallback(
    (key: RedisBytes) => {
      setSelectedKey(key);
      startScan();
    },
    [startScan]
  );

  const handleKeyDeleted = useCallback(() => {
    setSelectedKey(null);
    startScan();
  }, [startScan]);

  const openNewKey = useCallback(() => {
    edits.clearError();
    setNewKeyOpen(true);
  }, [edits]);

  const handleCreateKey = useCallback(
    async (key: string, value: RedisNewKeyValue, ttlMs?: string) => {
      const outcome = await edits.createKey(key, value, ttlMs);
      if (!outcome.ok) return;
      setNewKeyOpen(false);
      handleKeyRenamed(redisBytesFromBase64(key));
    },
    [edits, handleKeyRenamed]
  );

  const handleToggleFolder = useCallback((path: string) => {
    setExpandedPaths(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const handleDelimiterChange = useCallback(
    (nextRaw: string) => {
      const sanitized = sanitizeRedisKeyDelimiter(nextRaw);
      updateTabPayload(tabId, REDIS_KEYS_TAB_KIND, prev => ({
        ...prev,
        delimiter: sanitized
      }));
    },
    [tabId]
  );

  const handleApplyFilter = useCallback(
    (next: { matchInput?: string; typeFilter?: string }) => {
      startScan(next);
    },
    [startScan]
  );

  return (
    <div data-testid="redis-keys-tab" className="bg-bg-app flex h-full min-h-0 w-full">
      <RedisKeyTreePane
        scanState={scanState}
        rows={rows}
        keyTypes={keyTypes}
        selectedKeyBytes={selectedKey?.bytes ?? null}
        delimiter={delimiter}
        isVisible={isActive}
        onApplyFilter={handleApplyFilter}
        onDelimiterChange={handleDelimiterChange}
        onLoadMore={loadMore}
        onRetry={retry}
        onToggleFolder={handleToggleFolder}
        onSelectKey={setSelectedKey}
        onKeyVisible={reportVisibleKey}
        {...(!readOnly && { onNewKey: openNewKey })}
      />
      <RedisValueViewer
        selectedKey={selectedKey}
        state={valueState}
        isVisible={isActive}
        onLoadMore={loadMoreValue}
        onReload={reloadValue}
        edits={edits}
        readOnly={readOnly}
        onKeyRenamed={handleKeyRenamed}
        onKeyDeleted={handleKeyDeleted}
        streamTarget={streamTarget}
      />
      {newKeyOpen && (
        <RedisNewKeyDialog
          busy={edits.busy}
          error={edits.error}
          onSubmit={(key, value, ttlMs) => void handleCreateKey(key, value, ttlMs)}
          onClose={() => {
            setNewKeyOpen(false);
            edits.clearError();
          }}
        />
      )}
    </div>
  );
}
