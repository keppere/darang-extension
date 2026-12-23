import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, RotateCcw, X } from 'lucide-react';
import type { SftpTransfer, SftpTransferCounts } from '@ext/ssh/shared/types';
import { Button } from '@host/renderer/ui';
import { longBytes, rate } from '@ext/ssh/renderer/monitorFormat';

interface Props {
  /** The listed ones: running, the next queued, the finished kept. */
  transfers: SftpTransfer[];
  /** Every transfer of the tab, by state — a batch can be far longer than the list. */
  counts: SftpTransferCounts | null;
  onCancelAll: () => void;
  onCancel: (id: string) => void;
  onRetry: (id: string) => void;
  onClearFinished: () => void;
}

const ACTIVE = new Set(['queued', 'running']);

const STATE_TEXT: Record<SftpTransfer['state'], string> = {
  queued: 'Queued',
  running: 'Running',
  done: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
  skipped: 'Skipped'
};

/** The tab's transfers: a one-line summary, opening to the full list. */
export function TransferTray({
  transfers,
  counts,
  onCancelAll,
  onCancel,
  onRetry,
  onClearFinished
}: Props) {
  const [open, setOpen] = useState(true);
  if (transfers.length === 0) return null;
  const c = counts ?? {
    queued: transfers.filter(t => t.state === 'queued').length,
    running: transfers.filter(t => t.state === 'running').length,
    done: transfers.filter(t => t.state === 'done').length,
    failed: transfers.filter(t => t.state === 'failed').length,
    cancelled: transfers.filter(t => t.state === 'cancelled').length,
    skipped: transfers.filter(t => t.state === 'skipped').length
  };
  const active = c.queued + c.running;
  const total = active + c.done + c.failed + c.cancelled + c.skipped;
  const finished = total - active;
  const running = transfers.find(t => t.state === 'running');
  // The file being copied first, then what's waiting, then what's finished —
  // in a batch of thousands the one moving must not scroll away.
  const ordered = [
    ...transfers.filter(t => t.state === 'running'),
    ...transfers.filter(t => t.state === 'queued'),
    ...transfers.filter(t => !ACTIVE.has(t.state))
  ];
  const unlisted = c.queued - transfers.filter(t => t.state === 'queued').length;

  return (
    <section
      className="border-border bg-bg-panel flex max-h-[40%] min-h-0 flex-col border-t"
      aria-label="Transfers"
      data-testid="sftp-transfers"
    >
      <div className="flex items-center gap-2 px-3 py-1.5 text-xs">
        <button
          type="button"
          className="text-text-primary flex items-center gap-1 font-semibold"
          onClick={() => setOpen(o => !o)}
          aria-expanded={open}
        >
          {open ? <ChevronDown size={13} /> : <ChevronUp size={13} />}
          Transfers
        </button>
        <span className="text-text-muted">
          {active > 0 ? `${finished} of ${total} files` : 'All finished'}
          {c.failed > 0 && <span className="text-error"> · {c.failed} failed</span>}
          {running && ` · ${running.name} ${rate(running.rate)}`}
        </span>
        <span className="flex-1" />
        {active > 1 && (
          <Button size="sm" variant="ghost" onClick={onCancelAll}>
            Cancel all
          </Button>
        )}
        {finished > 0 && (
          <Button size="sm" variant="ghost" onClick={onClearFinished}>
            Clear finished
          </Button>
        )}
      </div>
      {open && (
        <ul className="min-h-0 flex-1 overflow-y-auto pb-1" role="list">
          {ordered.map(t => {
            const pct = t.total > 0 ? Math.min(100, (t.bytes / t.total) * 100) : 0;
            return (
              <li
                key={t.id}
                className="hover:bg-bg-hover flex items-center gap-2 px-3 py-1 text-xs"
                aria-label={`${t.direction} ${t.name} ${t.state}`}
              >
                {t.direction === 'download' ? (
                  <ArrowDown size={12} className="text-success shrink-0" aria-label="download" />
                ) : (
                  <ArrowUp size={12} className="text-accent shrink-0" aria-label="upload" />
                )}
                <span
                  className="min-w-0 flex-1 truncate font-mono"
                  title={`${t.source} → ${t.target}`}
                >
                  {t.name}
                </span>
                {t.state === 'running' ? (
                  <span className="flex w-[220px] shrink-0 items-center gap-2">
                    <span
                      className="bg-bg-hover h-1.5 flex-1 overflow-hidden rounded-full"
                      role="progressbar"
                      aria-label={`${t.name} progress`}
                      aria-valuenow={Math.round(pct)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                    >
                      <span
                        className="bg-accent block h-full rounded-full"
                        style={{ width: `${pct}%` }}
                      />
                    </span>
                    <span className="text-text-muted w-[90px] text-right font-mono">
                      {Math.round(pct)}% {longBytes(t.total)}
                    </span>
                  </span>
                ) : (
                  <span
                    className={`w-[220px] shrink-0 truncate text-right ${
                      t.state === 'failed' ? 'text-error' : 'text-text-muted'
                    }`}
                    title={t.error}
                  >
                    {STATE_TEXT[t.state]}
                    {t.error
                      ? ` — ${t.error}`
                      : t.state === 'done'
                        ? ` · ${longBytes(t.total)}`
                        : ''}
                  </span>
                )}
                {ACTIVE.has(t.state) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Cancel"
                    aria-label={`Cancel ${t.name}`}
                    onClick={() => onCancel(t.id)}
                  >
                    <X size={12} />
                  </Button>
                )}
                {(t.state === 'failed' || t.state === 'cancelled') && !t.noRetry && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Retry"
                    aria-label={`Retry ${t.name}`}
                    onClick={() => onRetry(t.id)}
                  >
                    <RotateCcw size={12} />
                  </Button>
                )}
              </li>
            );
          })}
          {unlisted > 0 && (
            <li className="text-text-muted px-3 py-1 text-xs italic">
              …and {unlisted.toLocaleString()} more queued
            </li>
          )}
        </ul>
      )}
    </section>
  );
}
