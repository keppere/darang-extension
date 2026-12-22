// ──────────────────────────────────────────────
// PubSubTab — Redis Pub/Sub tab (R7 #483).
//
// Opens a dedicated worker MessagePort stream on mount and closes its port on unmount
// (React StrictMode safe). Always acks incoming batches even while paused so worker
// backpressure never stalls due to UI pause.
// ──────────────────────────────────────────────

import { useEffect, useReducer, type Dispatch, type FormEvent } from 'react';
import { Pause, Play, Radio, RefreshCw, Send, Trash2, X } from 'lucide-react';
import type { TabViewProps } from '@host/renderer/tabKinds';
import { Badge, Button, Checkbox, Input, SegmentedControl } from '@host/renderer/ui';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import {
  isRedisPubSubStreamMessage,
  parseRedisDbIndex,
  type RedisPubSubChannelInfo
} from '@ext/dialect-redis/shared';
import {
  INITIAL_PUBSUB_FORM_STATE,
  pubsubFormReducer,
  type PubSubPublishFeedback,
  type PubSubSubscribeMode
} from './pubsubForm';
import {
  formatBase64AsHex,
  formatByteSize,
  formatPubSubTime,
  INITIAL_PUBSUB_LOG_STATE,
  PUBSUB_LOG_CAP,
  pubsubLogReducer,
  type PubSubLogAction,
  type PubSubLogEntry,
  type PubSubLogState
} from './pubsubLog';
import { claimPubSubPort, redisPubSubApi, type PubSubTargets } from './redisPubsub.api';

const log = rootLog.child('redis-pubsub');

const SUBSCRIBE_MODE_OPTIONS: Array<{ value: PubSubSubscribeMode; label: string }> = [
  { value: 'channel', label: 'Channel' },
  { value: 'pattern', label: 'Pattern' },
  { value: 'shard', label: 'Sharded' }
];

/** The request's targets for one subscription row or input, by mode. */
function targetsFor(mode: PubSubSubscribeMode, target: string): PubSubTargets {
  if (mode === 'pattern') return { patterns: [target] };
  if (mode === 'shard') return { shardChannels: [target] };
  return { channels: [target] };
}

const STATUS_BADGE: Record<
  PubSubLogState['status'],
  { label: string; variant: 'success' | 'info' | 'warning' | 'error' }
> = {
  connecting: { label: 'Connecting…', variant: 'info' },
  open: { label: 'Connected', variant: 'success' },
  closed: { label: 'Closed', variant: 'warning' },
  error: { label: 'Error', variant: 'error' }
};

interface PubSubHeaderProps {
  readonly database: string;
  readonly state: PubSubLogState;
  readonly onTogglePause: () => void;
  readonly onClear: () => void;
  readonly onReconnect: () => void;
}

function PubSubHeader({ database, state, onTogglePause, onClear, onReconnect }: PubSubHeaderProps) {
  const status = STATUS_BADGE[state.status];
  return (
    <div className="border-border bg-bg-surface flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
      <div className="flex items-center gap-2">
        <Radio size={15} className="text-accent shrink-0" />
        <span className="text-text-primary text-sm font-semibold">Pub/Sub</span>
        <span className="text-text-muted text-xs font-(--font-mono)">{database}</span>
        <Badge variant={status.variant} data-testid="redis-pubsub-status">
          {status.label}
        </Badge>
        {state.dropped > 0 && (
          <Badge variant="warning" data-testid="redis-pubsub-dropped">
            {state.dropped} dropped
          </Badge>
        )}
        {state.skippedWhilePaused > 0 && (
          <Badge variant="info" data-testid="redis-pubsub-skipped">
            {state.skippedWhilePaused} skipped
          </Badge>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="text-text-muted text-xs" data-testid="redis-pubsub-count">
          {state.entries.length} / {PUBSUB_LOG_CAP} shown ({state.totalReceived} received)
        </span>
        <Button
          size="sm"
          variant="secondary"
          icon={state.paused ? <Play size={12} /> : <Pause size={12} />}
          onClick={onTogglePause}
          data-testid="redis-pubsub-pause"
        >
          {state.paused ? 'Resume' : 'Pause'}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={<Trash2 size={12} />}
          onClick={onClear}
          data-testid="redis-pubsub-clear"
        >
          Clear
        </Button>
        {(state.status === 'closed' || state.status === 'error') && (
          <Button
            size="sm"
            variant="primary"
            onClick={onReconnect}
            data-testid="redis-pubsub-reconnect"
          >
            Reconnect
          </Button>
        )}
      </div>
    </div>
  );
}

interface PubSubSidebarProps {
  readonly state: PubSubLogState;
  readonly subInput: string;
  readonly subMode: PubSubSubscribeMode;
  readonly subError: string | undefined;
  readonly subBusy: boolean;
  readonly channelsFilter: string;
  readonly serverChannels: readonly RedisPubSubChannelInfo[];
  readonly channelsLoading: boolean;
  readonly channelsError: string | undefined;
  readonly onSubInputChange: (value: string) => void;
  readonly onSubModeChange: (mode: PubSubSubscribeMode) => void;
  readonly onSubscribe: (e: FormEvent) => void;
  readonly onQuickSubscribeChannel: (channel: string) => void;
  readonly onUnsubscribe: (kind: PubSubSubscribeMode, target: string) => void;
  readonly onChannelsFilterChange: (value: string) => void;
  readonly onRefreshChannels: () => void;
}

function PubSubSidebar({
  state,
  subInput,
  subMode,
  subError,
  subBusy,
  channelsFilter,
  serverChannels,
  channelsLoading,
  channelsError,
  onSubInputChange,
  onSubModeChange,
  onSubscribe,
  onQuickSubscribeChannel,
  onUnsubscribe,
  onChannelsFilterChange,
  onRefreshChannels
}: PubSubSidebarProps) {
  const isStreamReady = state.status === 'open' && Boolean(state.streamId);
  return (
    <div className="border-border bg-bg-surface flex w-72 shrink-0 flex-col overflow-hidden border-r">
      <div className="border-border flex flex-col gap-2 border-b p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-text-secondary text-xs font-semibold tracking-wide uppercase">
            Subscribe
          </span>
          <SegmentedControl
            size="sm"
            ariaLabel="Subscription target type"
            value={subMode}
            onChange={onSubModeChange}
            options={SUBSCRIBE_MODE_OPTIONS}
          />
        </div>
        <form onSubmit={onSubscribe} className="flex items-start gap-1.5">
          <Input
            size="sm"
            value={subInput}
            onChange={e => onSubInputChange(e.target.value)}
            placeholder={subMode === 'pattern' ? 'e.g. events:*' : 'e.g. news'}
            disabled={!isStreamReady || subBusy}
            data-testid="redis-pubsub-subscribe-input"
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            disabled={!isStreamReady || subBusy || !subInput.trim()}
            loading={subBusy}
            data-testid="redis-pubsub-subscribe-btn"
          >
            Sub
          </Button>
        </form>
        {subError && (
          <div className="text-error text-xs" data-testid="redis-pubsub-subscribe-error">
            {subError}
          </div>
        )}
        <div
          className="flex max-h-40 flex-col gap-1 overflow-y-auto"
          data-testid="redis-pubsub-subscriptions"
        >
          {state.channels.length === 0 &&
          state.patterns.length === 0 &&
          state.shardChannels.length === 0 ? (
            <span className="text-text-muted text-xs">No active subscriptions</span>
          ) : (
            <>
              {state.channels.map(ch => (
                <div
                  key={`ch:${ch}`}
                  className="bg-bg-base border-border-subtle flex items-center justify-between gap-1 rounded border px-2 py-1 text-xs"
                >
                  <span className="text-text-primary truncate font-(--font-mono)" title={ch}>
                    {ch}
                  </span>
                  <Button
                    size="sm"
                    variant="icon"
                    aria-label={`Unsubscribe ${ch}`}
                    onClick={() => onUnsubscribe('channel', ch)}
                    data-testid={`redis-pubsub-unsub-channel-${ch}`}
                  >
                    <X size={12} />
                  </Button>
                </div>
              ))}
              {state.patterns.map(pat => (
                <div
                  key={`pat:${pat}`}
                  className="bg-bg-base border-border-subtle flex items-center justify-between gap-1 rounded border px-2 py-1 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="info">pat</Badge>
                    <span className="text-text-primary truncate font-(--font-mono)" title={pat}>
                      {pat}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="icon"
                    aria-label={`Unsubscribe pattern ${pat}`}
                    onClick={() => onUnsubscribe('pattern', pat)}
                    data-testid={`redis-pubsub-unsub-pattern-${pat}`}
                  >
                    <X size={12} />
                  </Button>
                </div>
              ))}
              {state.shardChannels.map(ch => (
                <div
                  key={`shard:${ch}`}
                  className="bg-bg-base border-border-subtle flex items-center justify-between gap-1 rounded border px-2 py-1 text-xs"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <Badge variant="info">shard</Badge>
                    <span className="text-text-primary truncate font-(--font-mono)" title={ch}>
                      {ch}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="icon"
                    aria-label={`Unsubscribe sharded channel ${ch}`}
                    onClick={() => onUnsubscribe('shard', ch)}
                    data-testid={`redis-pubsub-unsub-shard-${ch}`}
                  >
                    <X size={12} />
                  </Button>
                </div>
              ))}
            </>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-text-secondary text-xs font-semibold tracking-wide uppercase">
            Active Channels
          </span>
          <Button
            size="sm"
            variant="ghost"
            icon={<RefreshCw size={12} />}
            loading={channelsLoading}
            onClick={onRefreshChannels}
            data-testid="redis-pubsub-channels-refresh"
          >
            Refresh
          </Button>
        </div>
        <Input
          size="sm"
          value={channelsFilter}
          onChange={e => onChannelsFilterChange(e.target.value)}
          placeholder="Filter pattern (optional)"
          data-testid="redis-pubsub-channels-filter"
        />
        {channelsError && <div className="text-error text-xs">{channelsError}</div>}
        <div
          className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto"
          data-testid="redis-pubsub-channels-list"
        >
          {serverChannels.length === 0 ? (
            <span className="text-text-muted text-xs">No active channels reported</span>
          ) : (
            serverChannels.map(item => (
              <div
                key={item.name}
                className="bg-bg-base border-border-subtle flex items-center justify-between gap-2 rounded border px-2 py-1 text-xs"
              >
                <span className="text-text-primary truncate font-(--font-mono)" title={item.name}>
                  {item.name}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Badge variant="info" title="PUBSUB NUMSUB count">
                    {item.subscribers}
                  </Badge>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!isStreamReady || state.channels.includes(item.name)}
                    onClick={() => onQuickSubscribeChannel(item.name)}
                  >
                    Sub
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

interface PubSubMessageRowProps {
  readonly entry: PubSubLogEntry;
  readonly showHex: boolean;
  readonly onToggleHex: () => void;
}

function PubSubMessageRow({ entry, showHex, onToggleHex }: PubSubMessageRowProps) {
  const payloadText = showHex ? formatBase64AsHex(entry.payload.bytes) : entry.payload.display;
  return (
    <div
      className="border-border-subtle hover:bg-bg-hover border-b px-3 py-2 text-xs"
      data-testid="redis-pubsub-entry"
    >
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-text-muted font-(--font-mono)">
            {formatPubSubTime(entry.receivedAt)}
          </span>
          <span className="text-accent font-(--font-mono) font-semibold">
            {entry.channel.display}
          </span>
          {entry.pattern && (
            <Badge variant="info" title="Matched pattern">
              {entry.pattern.display}
            </Badge>
          )}
          {!entry.payload.isUtf8 && <Badge variant="warning">binary</Badge>}
          {entry.truncated && <Badge variant="warning">truncated</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-text-muted font-(--font-mono)">{formatByteSize(entry.size)}</span>
          <Button size="sm" variant="ghost" onClick={onToggleHex}>
            {showHex ? 'Text' : 'Hex'}
          </Button>
        </div>
      </div>
      <pre className="text-text-primary m-0 overflow-x-auto font-(--font-mono) break-all whitespace-pre-wrap">
        {payloadText}
      </pre>
    </div>
  );
}

interface PubSubPublishBarProps {
  readonly channel: string;
  readonly payload: string;
  readonly busy: boolean;
  readonly feedback: PubSubPublishFeedback | undefined;
  readonly sharded: boolean;
  readonly onShardedChange: (value: boolean) => void;
  readonly onChannelChange: (value: string) => void;
  readonly onPayloadChange: (value: string) => void;
  readonly onPublish: (e: FormEvent) => void;
}

function PubSubPublishBar({
  channel,
  payload,
  busy,
  feedback,
  sharded,
  onShardedChange,
  onChannelChange,
  onPayloadChange,
  onPublish
}: PubSubPublishBarProps) {
  return (
    <form
      onSubmit={onPublish}
      className="border-border bg-bg-surface flex flex-col gap-1.5 border-t px-3 py-2"
      data-testid="redis-pubsub-publish-form"
    >
      <div className="flex items-center gap-2">
        <div className="w-52 shrink-0">
          <Input
            size="sm"
            value={channel}
            onChange={e => onChannelChange(e.target.value)}
            placeholder="Channel to publish"
            data-testid="redis-pubsub-publish-channel"
          />
        </div>
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            value={payload}
            onChange={e => onPayloadChange(e.target.value)}
            placeholder="Message payload"
            data-testid="redis-pubsub-publish-payload"
          />
        </div>
        <Checkbox
          label="Sharded"
          aria-label="Publish to a sharded channel (SPUBLISH)"
          checked={sharded}
          onChange={e => onShardedChange(e.target.checked)}
        />
        <Button
          type="submit"
          size="sm"
          variant="primary"
          icon={<Send size={12} />}
          disabled={busy || !channel.trim()}
          loading={busy}
          data-testid="redis-pubsub-publish-btn"
        >
          Publish
        </Button>
      </div>
      {feedback && (
        <div
          className={feedback.kind === 'error' ? 'text-error text-xs' : 'text-success text-xs'}
          data-testid="redis-pubsub-publish-result"
        >
          {feedback.text}
        </div>
      )}
    </form>
  );
}

/** Opens the Pub/Sub MessagePort stream on mount and tears it down cleanly on unmount (StrictMode-safe). */
function usePubSubStream(
  connectionId: string,
  dbIndex: number,
  connectAttempt: number,
  dispatch: Dispatch<PubSubLogAction>
): void {
  useEffect(() => {
    let cancelled = false;
    let activePort: MessagePort | null = null;
    let activeStreamId: string | null = null;
    const ac = new AbortController();
    const requestId = crypto.randomUUID();

    dispatch({ type: 'connecting' });

    const portPromise = claimPubSubPort(requestId, ac.signal);
    const openPromise = redisPubSubApi.open(connectionId, requestId, dbIndex);

    void Promise.all([openPromise, portPromise]).then(
      ([opened, claimed]) => {
        if (cancelled) {
          claimed.port.close();
          void bestEffort(
            () => redisPubSubApi.close(connectionId, opened.streamId),
            'close Pub/Sub stream after unmount',
            log
          );
          return;
        }
        activePort = claimed.port;
        activeStreamId = opened.streamId;
        dispatch({ type: 'opened', streamId: opened.streamId });

        claimed.port.onmessage = (event: MessageEvent<unknown>) => {
          if (cancelled) return;
          if (!isRedisPubSubStreamMessage(event.data)) return;
          const msg = event.data;
          switch (msg.kind) {
            case 'batch':
              // Always ack even when paused so worker backpressure stays responsive.
              claimed.port.postMessage({ kind: 'ack', seq: msg.seq });
              dispatch({ type: 'batch', items: msg.items, dropped: msg.dropped });
              break;
            case 'end':
              dispatch({ type: 'ended', error: msg.error });
              claimed.port.close();
              break;
            default:
              msg satisfies never;
          }
        };
        claimed.port.start();
      },
      err => {
        if (cancelled) {
          void bestEffort(
            () => openPromise.then(res => redisPubSubApi.close(connectionId, res.streamId)),
            'close late Pub/Sub stream after unmount',
            log
          );
          void bestEffort(
            () => portPromise.then(claimed => claimed.port.close()),
            'close late Pub/Sub port after unmount',
            log
          );
          return;
        }
        dispatch({ type: 'ended', error: errorMessage(err) });
      }
    );

    return () => {
      cancelled = true;
      ac.abort();
      if (activePort) {
        activePort.onmessage = null;
        activePort.close();
        activePort = null;
      }
      if (activeStreamId) {
        const closingId = activeStreamId;
        activeStreamId = null;
        void bestEffort(
          () => redisPubSubApi.close(connectionId, closingId),
          'close Pub/Sub stream on unmount',
          log
        );
      }
    };
  }, [connectionId, dbIndex, connectAttempt, dispatch]);
}

export function PubSubTab({ payload }: TabViewProps<'redis-pubsub'>) {
  const { connectionId, database } = payload;
  const dbIndex = parseRedisDbIndex(database);

  const [state, dispatch] = useReducer(pubsubLogReducer, INITIAL_PUBSUB_LOG_STATE);
  const [form, dispatchForm] = useReducer(pubsubFormReducer, INITIAL_PUBSUB_FORM_STATE);

  usePubSubStream(connectionId, dbIndex, form.connectAttempt, dispatch);

  async function subscribeTargets(targets: PubSubTargets, clearInput = false): Promise<void> {
    if (!state.streamId) return;
    dispatchForm({ type: 'subStart' });
    try {
      const updated = await redisPubSubApi.subscribe(connectionId, state.streamId, targets);
      dispatch({
        type: 'subscriptions',
        channels: updated.channels,
        patterns: updated.patterns,
        shardChannels: updated.shardChannels
      });
      dispatchForm({ type: 'subDone', clearInput });
    } catch (err) {
      dispatchForm({ type: 'subError', error: errorMessage(err) });
    }
  }

  async function handleSubscribeSubmit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const target = form.subInput.trim();
    if (!target) return;
    await subscribeTargets(targetsFor(form.subMode, target), true);
  }

  async function handleUnsubscribe(kind: PubSubSubscribeMode, target: string): Promise<void> {
    if (!state.streamId) return;
    dispatchForm({ type: 'clearSubError' });
    try {
      const updated = await redisPubSubApi.unsubscribe(
        connectionId,
        state.streamId,
        targetsFor(kind, target)
      );
      dispatch({
        type: 'subscriptions',
        channels: updated.channels,
        patterns: updated.patterns,
        shardChannels: updated.shardChannels
      });
    } catch (err) {
      dispatchForm({ type: 'subError', error: errorMessage(err) });
    }
  }

  async function handlePublish(event: FormEvent): Promise<void> {
    event.preventDefault();
    const channel = form.pubChannel.trim();
    if (!channel) return;
    dispatchForm({ type: 'pubStart' });
    try {
      const res = await redisPubSubApi.publish(
        connectionId,
        dbIndex,
        channel,
        form.pubPayload,
        form.pubSharded
      );
      dispatchForm({
        type: 'pubResult',
        feedback: {
          kind: 'ok',
          text: `Published to ${res.receivers} subscriber${res.receivers === 1 ? '' : 's'}.`
        }
      });
    } catch (err) {
      dispatchForm({
        type: 'pubResult',
        feedback: { kind: 'error', text: errorMessage(err) }
      });
    }
  }

  async function handleRefreshChannels(): Promise<void> {
    dispatchForm({ type: 'channelsStart' });
    try {
      const res = await redisPubSubApi.channels(
        connectionId,
        dbIndex,
        form.channelsFilter.trim() || undefined
      );
      dispatchForm({ type: 'channelsLoaded', channels: res.channels });
    } catch (err) {
      dispatchForm({ type: 'channelsError', error: errorMessage(err) });
    }
  }

  return (
    <div
      className="bg-bg-app text-text-primary flex h-full w-full flex-col overflow-hidden"
      data-testid="redis-pubsub-tab"
    >
      <PubSubHeader
        database={database}
        state={state}
        onTogglePause={() => dispatch({ type: 'togglePause' })}
        onClear={() => {
          dispatch({ type: 'clear' });
          dispatchForm({ type: 'clearHex' });
        }}
        onReconnect={() => dispatchForm({ type: 'reconnect' })}
      />

      {state.error && (
        <div
          className="border-border bg-bg-elevated text-error border-b px-3 py-1.5 text-xs"
          data-testid="redis-pubsub-error"
        >
          {state.error}
        </div>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <PubSubSidebar
          state={state}
          subInput={form.subInput}
          subMode={form.subMode}
          subError={form.subError}
          subBusy={form.subBusy}
          channelsFilter={form.channelsFilter}
          serverChannels={form.serverChannels}
          channelsLoading={form.channelsLoading}
          channelsError={form.channelsError}
          onSubInputChange={value => dispatchForm({ type: 'setSubInput', value })}
          onSubModeChange={mode => dispatchForm({ type: 'setSubMode', mode })}
          onSubscribe={handleSubscribeSubmit}
          onQuickSubscribeChannel={ch => void subscribeTargets({ channels: [ch] })}
          onUnsubscribe={(kind, target) => void handleUnsubscribe(kind, target)}
          onChannelsFilterChange={value => dispatchForm({ type: 'setChannelsFilter', value })}
          onRefreshChannels={() => void handleRefreshChannels()}
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto" data-testid="redis-pubsub-log">
            {state.entries.length === 0 ? (
              <div className="text-text-muted flex h-full items-center justify-center p-6 text-xs">
                Subscribe to a channel or pattern to stream messages.
              </div>
            ) : (
              state.entries.map(entry => (
                <PubSubMessageRow
                  key={entry.id}
                  entry={entry}
                  showHex={form.hexIds.has(entry.id) || !entry.payload.isUtf8}
                  onToggleHex={() => dispatchForm({ type: 'toggleHex', id: entry.id })}
                />
              ))
            )}
          </div>

          <PubSubPublishBar
            channel={form.pubChannel}
            payload={form.pubPayload}
            busy={form.pubBusy}
            feedback={form.pubFeedback}
            sharded={form.pubSharded}
            onShardedChange={value => dispatchForm({ type: 'setPubSharded', value })}
            onChannelChange={value => dispatchForm({ type: 'setPubChannel', value })}
            onPayloadChange={value => dispatchForm({ type: 'setPubPayload', value })}
            onPublish={handlePublish}
          />
        </div>
      </div>
    </div>
  );
}
