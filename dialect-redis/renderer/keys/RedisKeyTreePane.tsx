// ──────────────────────────────────────────────
// Left pane of the Redis key browser: filters, progress line, load-more, and virtualized key tree.
// ──────────────────────────────────────────────

import { useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { Button, Input, Select } from '@host/renderer/ui';
import {
  DEFAULT_REDIS_KEY_DELIMITER,
  MAX_REDIS_KEY_DELIMITER_LENGTH
} from '@ext/dialect-redis/shared/redisConfig';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import type { KeyTreeRow } from '@ext/dialect-redis/shared/redisKeyTree';
import { RedisKeyTree } from './RedisKeyTree';
import type { RedisScanState } from './redisScanReducer';

const ALL_TYPES_OPTION = 'all';
const TYPE_OPTIONS = [
  { value: ALL_TYPES_OPTION, label: 'All types' },
  { value: 'string', label: 'string' },
  { value: 'hash', label: 'hash' },
  { value: 'list', label: 'list' },
  { value: 'set', label: 'set' },
  { value: 'zset', label: 'zset' },
  { value: 'stream', label: 'stream' },
  { value: 'ReJSON-RL', label: 'ReJSON-RL' }
];

const PATTERN_DEBOUNCE_MS = 250;

export interface RedisKeyTreePaneProps {
  readonly scanState: RedisScanState;
  readonly rows: KeyTreeRow[];
  readonly keyTypes: Readonly<Record<string, string>>;
  readonly selectedKeyBytes: string | null;
  readonly delimiter: string;
  readonly isVisible: boolean;
  readonly onApplyFilter: (next: { matchInput?: string; typeFilter?: string }) => void;
  readonly onDelimiterChange: (delimiter: string) => void;
  readonly onLoadMore: () => void;
  readonly onRetry: () => void;
  readonly onToggleFolder: (path: string) => void;
  readonly onSelectKey: (key: RedisBytes) => void;
  readonly onKeyVisible: (key: RedisBytes) => void;
  /** Opens the new-key form; absent on a read-only connection. */
  readonly onNewKey?: () => void;
}

export function RedisKeyTreePane({
  scanState,
  rows,
  keyTypes,
  selectedKeyBytes,
  delimiter,
  isVisible,
  onApplyFilter,
  onDelimiterChange,
  onLoadMore,
  onRetry,
  onToggleFolder,
  onSelectKey,
  onKeyVisible,
  onNewKey
}: RedisKeyTreePaneProps) {
  const [patternDraft, setPatternDraft] = useState(scanState.matchInput);
  const [delimiterDraft, setDelimiterDraft] = useState(
    delimiter === DEFAULT_REDIS_KEY_DELIMITER ? '' : delimiter
  );

  useEffect(() => {
    if (patternDraft === scanState.matchInput) return;
    const timer = window.setTimeout(() => {
      onApplyFilter({ matchInput: patternDraft });
    }, PATTERN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [patternDraft, scanState.matchInput, onApplyFilter]);

  const countText = scanState.keyCount.toLocaleString();
  const statusLabel = (() => {
    switch (scanState.status) {
      case 'scanning':
        return `${countText} keys loaded · scanning…`;
      case 'capped':
        return `${countText} keys loaded`;
      case 'done':
        return `${countText} ${scanState.keyCount === 1 ? 'key' : 'keys'} loaded · done`;
      case 'error':
        return `${countText} keys loaded · error`;
      case 'idle':
        return `${countText} keys loaded`;
    }
  })();

  return (
    <div className="border-border bg-bg-surface flex h-full w-90 max-w-2/5 shrink-0 flex-col border-r">
      <div className="border-border-subtle flex flex-col gap-2 border-b p-2">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <Input
              data-testid="redis-keys-pattern"
              size="sm"
              aria-label="Filter pattern"
              value={patternDraft}
              onChange={e => setPatternDraft(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') onApplyFilter({ matchInput: patternDraft });
              }}
              placeholder="Pattern (plain word → *word*)"
              spellCheck={false}
              className="font-mono"
            />
          </div>
          <Button
            type="button"
            variant="icon"
            size="sm"
            data-testid="redis-keys-refresh"
            title="Refresh keys"
            aria-label="Refresh keys"
            onClick={() => onApplyFilter({ matchInput: patternDraft })}
          >
            <RefreshCw
              size={14}
              className={scanState.status === 'scanning' ? 'animate-spin' : undefined}
            />
          </Button>
          {onNewKey && (
            <Button
              type="button"
              variant="icon"
              size="sm"
              data-testid="redis-keys-new"
              title="New key"
              aria-label="New key"
              onClick={onNewKey}
            >
              <Plus size={14} />
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <Select
              data-testid="redis-keys-type"
              size="sm"
              aria-label="Key type filter"
              value={scanState.typeFilter === '' ? ALL_TYPES_OPTION : scanState.typeFilter}
              options={TYPE_OPTIONS}
              onChange={e => {
                const value = e.target.value;
                onApplyFilter({ typeFilter: value === ALL_TYPES_OPTION ? '' : value });
              }}
            />
          </div>
          <div className="w-20 shrink-0">
            <Input
              data-testid="redis-keys-delimiter"
              size="sm"
              aria-label="Key tree delimiter"
              title="Folder delimiter (1–8 chars)"
              value={delimiterDraft}
              maxLength={MAX_REDIS_KEY_DELIMITER_LENGTH}
              placeholder={DEFAULT_REDIS_KEY_DELIMITER}
              spellCheck={false}
              className="font-mono"
              onChange={e => {
                const next = e.target.value.slice(0, MAX_REDIS_KEY_DELIMITER_LENGTH);
                setDelimiterDraft(next);
                onDelimiterChange(next === '' ? DEFAULT_REDIS_KEY_DELIMITER : next);
              }}
            />
          </div>
        </div>
        <div className="text-text-secondary flex items-center justify-between gap-2 text-xs">
          <span data-testid="redis-keys-status" className="min-w-0 truncate">
            {statusLabel}
          </span>
          {scanState.status === 'capped' && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-keys-load-more"
              onClick={onLoadMore}
              className="shrink-0"
            >
              Load more
            </Button>
          )}
        </div>
        {scanState.restartedNodes !== undefined && scanState.restartedNodes > 0 && (
          <div data-testid="redis-keys-restarted" className="text-status-warning text-xs">
            A cluster node failed over during the scan, so its keys were scanned again from the
            start.
          </div>
        )}
        {scanState.status === 'error' && scanState.error && (
          <div
            data-testid="redis-keys-error"
            className="border-status-error bg-bg-elevated text-status-error flex items-center justify-between gap-2 rounded-md border px-2 py-1.5 text-xs"
          >
            <span className="min-w-0 flex-1 break-words">{scanState.error}</span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-keys-retry"
              onClick={onRetry}
            >
              Retry
            </Button>
          </div>
        )}
      </div>

      <RedisKeyTree
        rows={rows}
        keyTypes={keyTypes}
        selectedKeyBytes={selectedKeyBytes}
        isVisible={isVisible}
        emptyText={scanState.status === 'scanning' ? 'Scanning keys…' : 'No matching keys.'}
        onToggleFolder={onToggleFolder}
        onSelectKey={onSelectKey}
        onKeyVisible={onKeyVisible}
      />
    </div>
  );
}
