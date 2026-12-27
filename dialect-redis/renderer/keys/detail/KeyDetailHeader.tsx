import type { ReactNode } from 'react';
import { Copy, ExternalLink, RefreshCw, Trash2, X } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { RedisKeyInfo } from '@ext/dialect-redis/shared/redisKeys';
import { formatRedisByteSize } from '../redisKeysFormat';
import { RedisTypeIcon, redisTypeLabel } from '../redisKeyTypes';

function factsOf({ memoryBytes, length, encoding }: RedisKeyInfo): string {
  return [
    memoryBytes === null ? '' : formatRedisByteSize(memoryBytes),
    length === null ? '' : `length ${Number(length).toLocaleString('en-US')}`,
    encoding ?? ''
  ]
    .filter(fact => fact !== '')
    .join(' · ');
}

interface IconButtonProps {
  readonly label: string;
  readonly testId: string;
  readonly className?: string;
  readonly children: ReactNode;
  readonly onClick: () => void;
}

function IconButton({ label, testId, className = '', children, onClick }: IconButtonProps) {
  return (
    <Button
      size="sm"
      variant="ghost"
      className={`h-6! w-6! shrink-0 p-0! ${className}`}
      title={label}
      aria-label={label}
      data-testid={testId}
      icon={children}
      onClick={onClick}
    />
  );
}

export interface KeyDetailHeaderProps {
  readonly info: RedisKeyInfo | null;
  /** Absent on a read-only connection. */
  readonly onDelete?: () => void;
  readonly onCopyName: () => void;
  readonly onReload: () => void;
  /** Absent in the key's own tab, like `onClose`. */
  readonly onOpenInTab?: () => void;
  readonly onClose?: () => void;
}

export function KeyDetailHeader({
  info,
  onDelete,
  onCopyName,
  onReload,
  onOpenInTab,
  onClose
}: KeyDetailHeaderProps) {
  return (
    <div className="border-border bg-bg-panel flex h-[36px] shrink-0 items-center gap-1 border-b px-3 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {info && (
          <>
            <RedisTypeIcon type={info.type} />
            <span className="font-semibold" data-testid="redis-key-type">
              {redisTypeLabel(info.type)}
            </span>
            <span className="text-text-muted truncate" data-testid="redis-key-facts">
              {factsOf(info)}
            </span>
          </>
        )}
      </div>
      {onDelete && (
        <IconButton
          label="Delete key"
          testId="redis-key-delete"
          className="text-error!"
          onClick={onDelete}
        >
          <Trash2 size={13} />
        </IconButton>
      )}
      <IconButton label="Copy key name" testId="redis-key-copy" onClick={onCopyName}>
        <Copy size={13} />
      </IconButton>
      <IconButton label="Reload" testId="redis-key-reload" onClick={onReload}>
        <RefreshCw size={13} />
      </IconButton>
      {onOpenInTab && (
        <IconButton label="Open in a tab" testId="redis-key-open-tab" onClick={onOpenInTab}>
          <ExternalLink size={13} />
        </IconButton>
      )}
      {onClose && (
        <IconButton label="Close (Esc)" testId="redis-key-close" onClick={onClose}>
          <X size={14} />
        </IconButton>
      )}
    </div>
  );
}
