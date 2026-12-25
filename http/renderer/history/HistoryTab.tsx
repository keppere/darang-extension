import { useState } from 'react';
import { RotateCw } from 'lucide-react';
import { Button, SearchBox, VirtualTree } from '@host/renderer/ui';
import { formatBytesKB } from '@host/renderer/platform';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { timeAgo } from '@host/renderer/time';
import { hostDialogs } from '@host/renderer/uiState';
import type { HttpHistoryRow } from '@ext/http/shared/history.types';
import { errorMessage } from '@shared/utils/errors';
import { MethodLabel } from '../collections/MethodLabel';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { formatDuration, statusColor } from '../response/replyTexts';
import { openHistoryEntry } from './openHistoryEntry';
import { useHistory } from './useHistory';

const ROW_PX = 44;

interface HistoryRowViewProps {
  row: HttpHistoryRow;
  environmentName?: string;
}

function HistoryRowView({ row, environmentName }: HistoryRowViewProps) {
  const { id, name, method, url, status, durationMs, size, sentAt } = row;
  const title = name || url;
  return (
    <div
      className="border-border-subtle flex items-center gap-1 border-b pr-2"
      style={{ height: ROW_PX }}
      data-testid="http-history-row"
    >
      <Button
        variant="ghost"
        className="h-full min-w-0 flex-1 justify-start rounded-none"
        aria-label={`Open ${title}`}
        onClick={() => void openHistoryEntry(id)}
      >
        <span className="flex w-full min-w-0 items-center gap-3 text-left text-xs">
          <MethodLabel method={method} />
          <span className="min-w-0 flex-1">
            <span className="text-text-primary block truncate">{title}</span>
            <span className="text-text-muted block truncate font-mono" title={url}>
              {url}
            </span>
          </span>
          {environmentName !== undefined && (
            <span className="text-text-muted max-w-32 shrink-0 truncate">{environmentName}</span>
          )}
          <span
            className={`w-16 shrink-0 text-right font-semibold ${status === undefined ? 'text-status-error' : statusColor(status)}`}
          >
            {status ?? 'No reply'}
          </span>
          <span className="text-text-muted w-16 shrink-0 text-right">
            {formatDuration(durationMs)}
          </span>
          <span className="text-text-muted w-16 shrink-0 text-right">
            {size === undefined ? '' : formatBytesKB(size)}
          </span>
          <span
            className="text-text-muted w-20 shrink-0 text-right"
            title={new Date(sentAt).toLocaleString()}
          >
            {timeAgo(sentAt)}
          </span>
        </span>
      </Button>
      <Button
        variant="icon"
        size="sm"
        title="Send again"
        aria-label={`Send ${title} again`}
        onClick={() => void openHistoryEntry(id, { shouldSend: true })}
      >
        <RotateCw size={13} />
      </Button>
    </div>
  );
}

async function clear(collectionId: string | undefined): Promise<void> {
  const isConfirmed = await hostDialogs.confirm({
    title: 'Clear the history?',
    message:
      collectionId === undefined
        ? 'This removes every earlier HTTP request from this device. Saved collections stay as they are.'
        : 'This removes the earlier requests of this collection from this device. The collection stays as it is.',
    confirmText: 'Clear',
    isDangerous: true
  });
  if (!isConfirmed) return;
  try {
    await httpApi.clearHistory(collectionId);
  } catch (err) {
    await hostDialogs.alert({ title: 'The history was not cleared', message: errorMessage(err) });
  }
}

/** The requests sent from this device, the last one first. */
export function HistoryTab({
  payload: { collectionId },
  isActive
}: Pick<TabViewProps<'http-history'>, 'payload' | 'isActive'>) {
  const [search, setSearch] = useState('');
  const { rows, error } = useHistory(collectionId, search);
  const environments = useEnvironmentsStore(s => s.environments);
  const names = new Map(environments.map(({ id, name }) => [id, name]));
  const isSearching = search.trim() !== '';
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="http-history">
      <div className="border-border-subtle flex shrink-0 items-center gap-2 border-b p-2">
        <SearchBox
          className="min-w-0 flex-1"
          placeholder="Search by name, method or URL"
          value={search}
          onChange={setSearch}
        />
        <Button
          size="sm"
          disabled={!isSearching && !rows?.length}
          onClick={() => void clear(collectionId)}
        >
          Clear history
        </Button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-text-secondary p-4 text-xs">
          {error}
        </p>
      )}
      {rows && (
        <VirtualTree
          rows={[...rows]}
          getRowId={({ id }) => id}
          estimateRowSize={() => ROW_PX}
          isVisible={isActive}
          className="min-h-0 flex-1 overflow-y-auto"
          emptyState={
            <p className="text-text-muted p-6 text-center text-xs">
              {isSearching
                ? 'Nothing matches.'
                : 'Requests you send are listed here, on this device only.'}
            </p>
          }
          renderRow={row => (
            <HistoryRowView
              row={row}
              environmentName={row.environmentId && names.get(row.environmentId)}
            />
          )}
        />
      )}
    </div>
  );
}
