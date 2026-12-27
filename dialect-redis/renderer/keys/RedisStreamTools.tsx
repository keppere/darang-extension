// ──────────────────────────────────────────────
// The stream viewer (R8 #484): the entries (R3's paged list, R4's add and delete), the stream's info, its consumer
// groups and their consumers, a group's pending list with acknowledge and claim, trimming, and a live tail. Writes
// are hidden on a read-only connection; the worker refuses them there anyway.
// ──────────────────────────────────────────────

import { useState, type ReactNode } from 'react';
import { Play, Plus, RefreshCw, Scissors, Square, Trash2, Users } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button, Checkbox, Input, SegmentedControl, Select } from '@host/renderer/ui';
import type {
  RedisStreamAction,
  RedisStreamActionResult,
  RedisStreamGroupInfo
} from '@ext/dialect-redis/shared/redisStreams';
import type { RedisStreamTarget } from '../redisStreams.api';
import {
  RedisStreamFormDialog,
  streamFormSpec,
  type RedisStreamFormKind
} from './RedisStreamDialogs';
import { textToBase64 } from './redisEditBytes';
import { useRedisStreamTail } from './useRedisStreamTail';
import {
  formatIdleMs,
  useRedisStreamConsumers,
  useRedisStreamOverview,
  useRedisStreamPending,
  useRedisStreamWrites,
  type RedisPendingState,
  type RedisStreamWrites
} from './useRedisStreamTools';

type StreamView = 'entries' | 'groups' | 'pending' | 'tail';

const VIEWS = [
  { value: 'entries' as const, label: 'Entries' },
  { value: 'groups' as const, label: 'Groups' },
  { value: 'pending' as const, label: 'Pending' },
  { value: 'tail' as const, label: 'Live tail' }
];

const plural = (count: string, one: string, many: string) =>
  `${count} ${count === '1' ? one : many}`;

function describeResult(action: RedisStreamAction, result: RedisStreamActionResult): string {
  switch (action.kind) {
    case 'ack':
      return `Acknowledged ${plural(result.count, 'entry', 'entries')}.`;
    case 'claim':
    case 'autoclaim':
      return `Claimed ${plural(result.count, 'entry', 'entries')}.`;
    case 'groupCreate':
      return 'Group created.';
    case 'groupSetId':
      return 'Group moved.';
    case 'groupDestroy':
      return result.count === '0' ? 'That group was already gone.' : 'Group deleted.';
    case 'consumerDelete':
      return `Consumer deleted with ${plural(result.count, 'pending entry', 'pending entries')}.`;
    case 'trim':
      return `Trimmed ${plural(result.count, 'entry', 'entries')}.`;
  }
}

interface OpenForm {
  readonly kind: RedisStreamFormKind;
  readonly group?: string;
  readonly ids?: readonly string[];
}

export interface RedisStreamToolsProps {
  readonly target: RedisStreamTarget;
  readonly editable: boolean;
  /** The paged entry list, shown under Entries. */
  readonly entries: ReactNode;
  /** Called after a write that changes the entries (a trim), so the entry list reloads. */
  readonly onEntriesChanged: () => void;
}

export function RedisStreamTools({
  target,
  editable,
  entries,
  onEntriesChanged
}: RedisStreamToolsProps) {
  const [view, setView] = useState<StreamView>('entries');
  const [form, setForm] = useState<OpenForm | null>(null);
  const overview = useRedisStreamOverview(target);
  const pending = useRedisStreamPending(target);
  const writes = useRedisStreamWrites(target);
  const info = overview.state.data?.info;
  const groups = overview.state.data?.groups ?? [];

  const runAction = async (action: RedisStreamAction): Promise<boolean> => {
    const result = await writes.run(action, r => describeResult(action, r));
    if (!result) return false;
    overview.reload();
    if (pending.filter) pending.reload();
    if (action.kind === 'trim') onEntriesChanged();
    return true;
  };

  const openPending = (group: RedisStreamGroupInfo) => {
    pending.show({ group: group.name.bytes });
    setView('pending');
  };

  return (
    <div data-testid="redis-stream-tools" className="flex min-h-0 flex-1 flex-col">
      <div className="border-border-subtle flex flex-wrap items-center gap-x-3 gap-y-1 border-b px-3 py-1.5 text-xs">
        <SegmentedControl
          size="sm"
          ariaLabel="Stream view"
          value={view}
          onChange={next => {
            // What the last action did belongs to the view it was done in.
            writes.clear();
            setView(next);
          }}
          options={VIEWS}
        />
        {info && (
          <span data-testid="redis-stream-info" className="text-text-secondary">
            Last id <strong className="text-text-primary font-mono">{info.lastGeneratedId}</strong>
            {' · '}
            {plural(info.groups, 'group', 'groups')}
            {info.entriesAdded !== null && ` · ${info.entriesAdded} added in all`}
          </span>
        )}
        <div className="ml-auto flex items-center gap-1">
          <Button
            type="button"
            variant="icon"
            size="sm"
            title="Reload stream info"
            aria-label="Reload stream info"
            onClick={overview.reload}
          >
            <RefreshCw
              size={13}
              className={overview.state.status === 'loading' ? 'animate-spin' : undefined}
            />
          </Button>
          {editable && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              data-testid="redis-stream-trim"
              onClick={() => setForm({ kind: 'trim' })}
            >
              <Scissors size={13} /> Trim
            </Button>
          )}
        </div>
      </div>

      <StreamBanner overviewError={overview.state.error} writes={writes} />

      {view === 'entries' && entries}
      {view === 'groups' && (
        <GroupsView
          target={target}
          groups={groups}
          editable={editable}
          busy={writes.busy}
          onNewGroup={() => setForm({ kind: 'groupCreate' })}
          onSetId={group => setForm({ kind: 'groupSetId', group: group.name.bytes })}
          onPending={openPending}
          onAction={runAction}
        />
      )}
      {view === 'pending' && (
        <PendingView
          groups={groups}
          pending={pending}
          editable={editable}
          busy={writes.busy}
          onAck={ids =>
            void runAction({ kind: 'ack', group: pending.filter?.group ?? '', ids: [...ids] })
          }
          onClaim={ids => setForm({ kind: 'claim', group: pending.filter?.group, ids })}
          onAutoClaim={() => setForm({ kind: 'autoclaim', group: pending.filter?.group })}
        />
      )}
      {view === 'tail' && <TailView target={target} />}

      {form && (
        <RedisStreamFormDialog
          spec={streamFormSpec(form.kind, form)}
          busy={writes.busy}
          error={writes.error}
          onSubmit={action =>
            void runAction(action).then(ok => {
              if (ok) setForm(null);
            })
          }
          onClose={() => {
            setForm(null);
            writes.clear();
          }}
        />
      )}
    </div>
  );
}

function StreamBanner({
  overviewError,
  writes
}: {
  overviewError: string | null;
  writes: RedisStreamWrites;
}) {
  const message = writes.error ?? overviewError;
  if (message) {
    return (
      <div
        data-testid="redis-stream-error"
        className="border-status-error text-status-error flex items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
      >
        <span>{message}</span>
        {writes.error && (
          <Button type="button" variant="secondary" size="sm" onClick={writes.clear}>
            Dismiss
          </Button>
        )}
      </div>
    );
  }
  if (!writes.notice) return null;
  return (
    <div
      data-testid="redis-stream-notice"
      className="text-status-success border-border-subtle border-b px-3 py-1.5 text-xs"
    >
      {writes.notice}
    </div>
  );
}

interface GroupsViewProps {
  readonly target: RedisStreamTarget;
  readonly groups: readonly RedisStreamGroupInfo[];
  readonly editable: boolean;
  readonly busy: boolean;
  readonly onNewGroup: () => void;
  readonly onSetId: (group: RedisStreamGroupInfo) => void;
  readonly onPending: (group: RedisStreamGroupInfo) => void;
  readonly onAction: (action: RedisStreamAction) => Promise<boolean>;
}

function GroupsView({
  target,
  groups,
  editable,
  busy,
  onNewGroup,
  onSetId,
  onPending,
  onAction
}: GroupsViewProps) {
  const consumers = useRedisStreamConsumers(target);
  const [openGroup, setOpenGroup] = useState<string | null>(null);

  const toggleConsumers = (group: RedisStreamGroupInfo) => {
    if (openGroup === group.name.bytes) {
      setOpenGroup(null);
      consumers.clear();
      return;
    }
    setOpenGroup(group.name.bytes);
    consumers.load(group.name.bytes);
  };

  const destroy = async (group: RedisStreamGroupInfo) => {
    const ok = await hostDialogs.confirm({
      title: 'Delete this consumer group?',
      message: `Delete the group "${group.name.display}" with its consumers and its ${plural(group.pending, 'pending entry', 'pending entries')}? The stream's entries stay.`,
      confirmText: 'Delete group',
      isDangerous: true
    });
    if (ok && (await onAction({ kind: 'groupDestroy', group: group.name.bytes })))
      setOpenGroup(null);
  };

  const deleteConsumer = async (
    group: string,
    name: { bytes: string; display: string },
    count: string
  ) => {
    const ok = await hostDialogs.confirm({
      title: 'Delete this consumer?',
      message: `Delete "${name.display}"? Its ${plural(count, 'pending entry', 'pending entries')} will no longer be pending for anyone.`,
      confirmText: 'Delete consumer',
      isDangerous: true
    });
    if (ok && (await onAction({ kind: 'consumerDelete', group, consumer: name.bytes })))
      consumers.load(group);
  };

  return (
    <div data-testid="redis-stream-groups" className="min-h-0 flex-1 overflow-auto text-xs">
      {editable && (
        <div className="px-3 py-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="redis-stream-new-group"
            onClick={onNewGroup}
          >
            <Plus size={13} /> New group
          </Button>
        </div>
      )}
      {groups.length === 0 && (
        <div className="text-text-secondary px-3 py-4">This stream has no consumer groups.</div>
      )}
      {groups.map(group => (
        <div
          key={group.name.bytes}
          data-testid="redis-stream-group"
          className="border-border-subtle border-b px-3 py-2"
        >
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <strong className="text-text-primary font-mono" data-testid="redis-stream-group-name">
              {group.name.display}
            </strong>
            <span>{plural(group.consumers, 'consumer', 'consumers')}</span>
            <span data-testid="redis-stream-group-pending">{group.pending} pending</span>
            <span>
              Last delivered <span className="font-mono">{group.lastDeliveredId}</span>
            </span>
            {group.lag !== null && <span>Lag {group.lag}</span>}
            <div className="ml-auto flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => toggleConsumers(group)}
              >
                <Users size={13} /> Consumers
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="redis-stream-group-pending-open"
                onClick={() => onPending(group)}
              >
                Pending
              </Button>
              {editable && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => onSetId(group)}
                  >
                    Move
                  </Button>
                  <Button
                    type="button"
                    variant="icon"
                    size="sm"
                    title="Delete group"
                    aria-label={`Delete group ${group.name.display}`}
                    data-testid="redis-stream-group-delete"
                    disabled={busy}
                    onClick={() => void destroy(group)}
                  >
                    <Trash2 size={13} />
                  </Button>
                </>
              )}
            </div>
          </div>
          {openGroup === group.name.bytes && consumers.state && (
            <div data-testid="redis-stream-consumers" className="mt-2 ml-4 flex flex-col gap-1">
              {consumers.state.status === 'loading' && (
                <span className="text-text-secondary">Loading consumers…</span>
              )}
              {consumers.state.error && (
                <span className="text-status-error">{consumers.state.error}</span>
              )}
              {consumers.state.data?.length === 0 && (
                <span className="text-text-secondary">No consumers yet.</span>
              )}
              {consumers.state.data?.map(consumer => (
                <div
                  key={consumer.name.bytes}
                  data-testid="redis-stream-consumer"
                  className="flex items-center gap-4"
                >
                  <span className="text-text-primary font-mono">{consumer.name.display}</span>
                  <span>{consumer.pending} pending</span>
                  <span>Idle {formatIdleMs(consumer.idleMs)}</span>
                  {editable && (
                    <Button
                      type="button"
                      variant="icon"
                      size="sm"
                      title="Delete consumer"
                      aria-label={`Delete consumer ${consumer.name.display}`}
                      disabled={busy}
                      onClick={() =>
                        void deleteConsumer(group.name.bytes, consumer.name, consumer.pending)
                      }
                    >
                      <Trash2 size={13} />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

interface PendingViewProps {
  readonly groups: readonly RedisStreamGroupInfo[];
  readonly pending: RedisPendingState;
  readonly editable: boolean;
  readonly busy: boolean;
  readonly onAck: (ids: readonly string[]) => void;
  readonly onClaim: (ids: readonly string[]) => void;
  readonly onAutoClaim: () => void;
}

function PendingView({
  groups,
  pending,
  editable,
  busy,
  onAck,
  onClaim,
  onAutoClaim
}: PendingViewProps) {
  const [consumer, setConsumer] = useState('');
  const [idle, setIdle] = useState('');
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const group = pending.filter?.group ?? '';
  const ids = pending.entries.map(e => e.id).filter(id => selected.has(id));

  const apply = (nextGroup = group) => {
    if (!nextGroup) return;
    setSelected(new Set());
    const seconds = Number(idle.trim());
    pending.show({
      group: nextGroup,
      ...(consumer.trim() && { consumer: textToBase64(consumer.trim()) }),
      ...(Number.isInteger(seconds) && seconds > 0 && { minIdleMs: seconds * 1_000 })
    });
  };

  const toggle = (id: string, on: boolean) =>
    setSelected(prev => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  return (
    <div
      data-testid="redis-stream-pending"
      className="flex min-h-0 flex-1 flex-col overflow-auto text-xs"
    >
      <div className="border-border-subtle flex flex-wrap items-end gap-2 border-b px-3 py-2">
        <Select
          label="Group"
          size="sm"
          value={group}
          options={[
            { value: '', label: groups.length ? 'Pick a group' : 'No groups' },
            ...groups.map(g => ({ value: g.name.bytes, label: g.name.display }))
          ]}
          onChange={e => apply(e.target.value)}
        />
        <Input
          label="Consumer"
          size="sm"
          value={consumer}
          onChange={e => setConsumer(e.target.value)}
        />
        <Input
          label="Idle at least (s)"
          size="sm"
          value={idle}
          onChange={e => setIdle(e.target.value)}
        />
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={!group}
          onClick={() => apply()}
        >
          Apply
        </Button>
      </div>
      {pending.summary && (
        <div data-testid="redis-stream-pending-summary" className="text-text-secondary px-3 py-1.5">
          {plural(pending.summary.total, 'entry', 'entries')} pending
          {pending.summary.minId && ` from ${pending.summary.minId} to ${pending.summary.maxId}`}
          {pending.summary.consumers.length > 0 &&
            ` · ${pending.summary.consumers.map(c => `${c.name.display}: ${c.pending}`).join(', ')}`}
        </div>
      )}
      {pending.error && <div className="text-status-error px-3 py-1.5">{pending.error}</div>}
      {editable && group && (
        <div className="flex items-center gap-1 px-3 py-1">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="redis-stream-ack"
            disabled={busy || ids.length === 0}
            onClick={() => onAck(ids)}
          >
            Acknowledge {ids.length || ''}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="redis-stream-claim"
            disabled={busy || ids.length === 0}
            onClick={() => onClaim(ids)}
          >
            Claim {ids.length || ''}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="redis-stream-autoclaim"
            disabled={busy}
            onClick={onAutoClaim}
          >
            Auto-claim idle…
          </Button>
        </div>
      )}
      <div className="min-h-32 flex-1 overflow-auto">
        {pending.entries.map(entry => (
          <div
            key={entry.id}
            data-testid="redis-stream-pending-row"
            className="border-border-subtle flex items-center gap-4 border-b px-3 py-1"
          >
            {editable && (
              <Checkbox
                aria-label={`Select ${entry.id}`}
                checked={selected.has(entry.id)}
                onChange={e => toggle(entry.id, e.target.checked)}
              />
            )}
            <span className="text-text-primary font-mono">{entry.id}</span>
            <span className="font-mono">{entry.consumer.display}</span>
            <span>Idle {formatIdleMs(entry.idleMs)}</span>
            <span>{plural(entry.deliveries, 'delivery', 'deliveries')}</span>
          </div>
        ))}
        {pending.status === 'ready' && pending.entries.length === 0 && (
          <div className="text-text-secondary px-3 py-4">Nothing pending here.</div>
        )}
        {!group && (
          <div className="text-text-secondary px-3 py-4">
            Pick a group to see its pending entries.
          </div>
        )}
        {pending.nextAfter && (
          <div className="px-3 py-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              loading={pending.status === 'loading'}
              onClick={pending.loadMore}
            >
              Load more
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function TailView({ target }: { target: RedisStreamTarget }) {
  const tail = useRedisStreamTail(target);
  const live = tail.status === 'live' || tail.status === 'starting';
  return (
    <div
      data-testid="redis-stream-tail"
      className="flex min-h-0 flex-1 flex-col overflow-auto text-xs"
    >
      <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-2">
        {live ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            data-testid="redis-stream-tail-stop"
            onClick={tail.stop}
          >
            <Square size={13} /> Stop
          </Button>
        ) : (
          <Button
            type="button"
            variant="primary"
            size="sm"
            data-testid="redis-stream-tail-start"
            onClick={tail.start}
          >
            <Play size={13} /> Start
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={tail.entries.length === 0}
          onClick={tail.clear}
        >
          Clear
        </Button>
        <span data-testid="redis-stream-tail-status" className="text-text-secondary">
          {tail.status === 'starting' && 'Starting…'}
          {tail.status === 'live' && 'Watching for new entries'}
          {tail.status === 'ended' && (tail.error ? `Stopped: ${tail.error}` : 'Stopped')}
          {tail.status === 'idle' && 'Shows entries added from now on'}
          {tail.dropped > 0 && ` · ${tail.dropped} older entries not kept`}
        </span>
      </div>
      <div className="min-h-32 flex-1 overflow-auto">
        {tail.entries.map(entry => (
          <div
            key={entry.id}
            data-testid="redis-stream-tail-row"
            className="border-border-subtle flex gap-4 border-b px-3 py-1"
          >
            <span className="text-text-primary shrink-0 font-mono">{entry.id}</span>
            <span className="truncate font-mono">
              {entry.fields.map(f => `${f.field.display}=${f.value.display}`).join('  ')}
              {entry.truncated && ' …'}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
