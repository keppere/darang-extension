import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { setKubeContainer as setContainer } from '../kubeTabs';
import { Search } from 'lucide-react';
import { Button, Input, Select, Toggle } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import type { KubeTab } from '../kubeTabs';
import { useKubeStream } from '../useKubeStream';
import { podContainers } from '../podContainers';
import { stripAnsi } from '../ansi';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { HighlightedText, LogToolbarActions } from './LogToolbarActions';
import { errorMessage } from '@shared/utils/errors';

/** What is kept of a log: the last lines, so a chatty pod cannot take the window's memory. */
const MAX_LINES = 20_000;
/** What is drawn of the kept lines. */
const SHOWN_LINES = 2_000;
const FLUSH_MS = 100;

const TAILS = [
  { value: '200', label: 'Last 200 lines' },
  { value: '1000', label: 'Last 1,000 lines' },
  { value: '5000', label: 'Last 5,000 lines' },
  { value: 'all', label: 'Everything' }
];

type Status = 'idle' | 'streaming' | 'ended' | 'error';

/** The kept lines of one stream, plus the line still being written. Changed as events arrive, outside any render. */
class LogLines {
  private readonly kept: string[] = [];
  private partial = '';

  append(data: string): void {
    const parts = (this.partial + data).split('\n');
    this.partial = parts.pop() ?? '';
    // A loop, not a spread: one chunk of a big log can hold more lines than a call can take as arguments.
    for (const part of parts) this.kept.push(stripAnsi(part.replace(/\r$/, '')));
    if (this.kept.length > MAX_LINES) this.kept.splice(0, this.kept.length - MAX_LINES);
  }

  /** The stream ended: what was half written is a line now. */
  finish(): void {
    if (this.partial) this.kept.push(stripAnsi(this.partial.replace(/\r$/, '')));
    this.partial = '';
  }

  clear(): void {
    this.kept.length = 0;
    this.partial = '';
  }

  /** Every kept line, with a line still being written last. */
  all(): readonly string[] {
    return this.partial ? [...this.kept, stripAnsi(this.partial.replace(/\r$/, ''))] : this.kept;
  }
}

/**
 * A pod's log: follow it as it is written, read the one before a restart, filter the lines. The lines are kept in
 * memory only, and only the newest are drawn.
 */
export function KubeLogsTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const pod = tab.kubeObject;
  const podNamespace = pod?.namespace;
  const podName = pod?.name;

  const [containers, setContainers] = useState<string[]>([]);
  const [follow, setFollow] = useState(true);
  const [previous, setPrevious] = useState(false);
  const [timestamps, setTimestamps] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [tail, setTail] = useState('1000');
  const [filter, setFilter] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('');
  const [version, setVersion] = useState(0);
  /** Bumped by Reconnect, to start the stream again with the same options. */
  const [restart, setRestart] = useState(0);

  /** A new one for each stream, so lines of the previous one are gone in the render that starts it. */
  const [buffer, setBuffer] = useState(() => new LogLines());
  const flushTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);
  /** Whether the view is at the bottom: only then do new lines pull it along. */
  const stuck = useRef(true);
  /** Whether the reader has scrolled away from the newest line, which is when "Jump to latest" is offered. */
  const [away, setAway] = useState(false);

  const flush = useCallback(() => {
    flushTimer.current = undefined;
    setVersion(v => v + 1);
  }, []);
  const scheduleFlush = useCallback(() => {
    flushTimer.current ??= setTimeout(flush, FLUSH_MS);
  }, [flush]);

  const onEvent = useCallback(
    (event: KubeStreamEvent) => {
      if (event.kind === 'data') {
        buffer.append(event.data);
        // Even a chunk with no line break shows: a progress counter writes none.
        scheduleFlush();
        return;
      }
      buffer.finish();
      setStatus(event.reason ? 'error' : 'ended');
      setMessage(event.reason ?? '');
      scheduleFlush();
    },
    [buffer, scheduleFlush]
  );
  const { start, stop } = useKubeStream(clusterId, onEvent);

  // The pod's containers, for the picker; the log opens on the first until one is chosen.
  const readPod = useEffectEvent(() => pod);
  const pickFirstContainer = useEffectEvent((names: string[]) => {
    if (!tab.kubeContainer && names[0]) setContainer(tab.id, names[0]);
  });
  useEffect(() => {
    const target = readPod();
    if (!target || !clusterId) return;
    let current = true;
    kubeApi
      .object({ id: clusterId, ref: target, format: 'json' })
      .then(text => {
        if (!current) return;
        const names = podContainers(JSON.parse(text));
        setContainers(names);
        pickFirstContainer(names);
      })
      .catch(err => {
        if (!current) return;
        setStatus('error');
        setMessage(errorMessage(err));
      });
    return () => {
      current = false;
    };
    // The container is picked once; later changes come from the picker.
  }, [clusterId, podNamespace, podName]);

  const container = tab.kubeContainer;
  const isStreaming = !!podName && !!clusterId && !!container;
  // Each stream starts from here, in the same render: no lines, no message, and the view at the bottom.
  const streamKey = isStreaming
    ? [
        clusterId,
        podNamespace,
        podName,
        container,
        follow,
        previous,
        timestamps,
        tail,
        restart
      ].join('\u0000')
    : '';
  const [startedKey, setStartedKey] = useState('');
  if (startedKey !== streamKey) {
    setStartedKey(streamKey);
    if (isStreaming) {
      setBuffer(new LogLines());
      setAway(false);
      setStatus('streaming');
      setMessage('');
      setVersion(v => v + 1);
    }
  }
  useEffect(() => {
    if (!isStreaming) return;
    stuck.current = true;
    start(() =>
      kubeApi.logsStart({
        id: clusterId,
        pod: { namespace: podNamespace ?? '', name: podName },
        options: {
          container,
          follow,
          previous,
          timestamps,
          ...(tail === 'all' ? {} : { tailLines: Number(tail) })
        }
      })
    ).catch(err => {
      setStatus('error');
      setMessage(errorMessage(err));
    });
    return () => {
      stop();
      if (flushTimer.current) clearTimeout(flushTimer.current);
      flushTimer.current = undefined;
    };
  }, [
    isStreaming,
    clusterId,
    podNamespace,
    podName,
    container,
    follow,
    previous,
    timestamps,
    tail,
    restart,
    start,
    stop
  ]);

  const shown = useMemo(() => {
    void version;
    const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const all = buffer.all();
    const matched = terms.length
      ? all.filter(line => {
          const text = line.toLowerCase();
          return terms.every(t => text.includes(t));
        })
      : all;
    return { text: matched.slice(-SHOWN_LINES), matched: matched.length, kept: all.length };
  }, [buffer, version, filter]);

  // New lines follow the bottom, unless the reader scrolled up.
  useEffect(() => {
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const defaultFileName = `${pod?.name ?? 'pod'}-${container ?? 'container'}.log`;

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-nowrap items-center gap-2 overflow-x-auto border-b px-2 py-1">
        <div className="w-36 min-w-28 shrink-0">
          <Select
            size="sm"
            aria-label="Container"
            value={container ?? ''}
            onChange={e => setContainer(tab.id, e.target.value)}
            options={containers.map(name => ({ value: name, label: name }))}
          />
        </div>
        <div className="w-36 min-w-28 shrink-0">
          <Select
            size="sm"
            aria-label="How much"
            value={tail}
            onChange={e => setTail(e.target.value)}
            options={TAILS}
          />
        </div>
        <div className="w-44 min-w-24 shrink">
          <Input
            size="sm"
            value={filter}
            onChange={e => setFilter(e.target.value)}
            placeholder="Filter lines…"
            aria-label="Filter lines"
            leftIcon={<Search size={12} />}
            autoComplete="off"
            spellCheck={false}
          />
        </div>
        <Toggle label="Follow" checked={follow} onChange={e => setFollow(e.target.checked)} />
        <Toggle
          label="Previous run"
          checked={previous}
          onChange={e => setPrevious(e.target.checked)}
        />
        <Toggle
          label="Timestamps"
          checked={timestamps}
          onChange={e => setTimestamps(e.target.checked)}
        />
        <LogToolbarActions
          lines={shown.text}
          fileName={defaultFileName}
          wrap={wrap}
          onWrapChange={setWrap}
          onError={err => setMessage(err.message)}
        />
        <span
          className={`rounded border px-1.5 text-[10px] leading-4 ${status === 'streaming' && follow ? 'text-success border-success' : 'text-text-muted border-border'}`}
        >
          {status === 'streaming'
            ? follow
              ? 'Live'
              : 'Reading'
            : status === 'ended'
              ? 'Ended'
              : status === 'error'
                ? 'Stopped'
                : ''}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => {
              buffer.clear();
              setVersion(v => v + 1);
            }}
          >
            Clear
          </Button>
          <Button size="sm" onClick={() => setRestart(n => n + 1)}>
            Reconnect
          </Button>
        </div>
      </div>

      {message && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {message}
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          className="selectable text-text-primary h-full overflow-auto px-3 py-2 font-mono text-xs leading-5"
          role="log"
          aria-label="Log"
          onScroll={e => {
            const el = e.currentTarget;
            stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            setAway(!stuck.current);
          }}
        >
          {shown.text.length === 0 && (
            <div className="text-text-muted">
              {shown.kept > 0
                ? 'No line matches.'
                : status === 'streaming'
                  ? 'Waiting for the pod to write…'
                  : 'This log is empty.'}
            </div>
          )}
          {shown.text.map((line, i) => (
            <div key={i} className={wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'}>
              <HighlightedText text={line} filter={filter} />
            </div>
          ))}
        </div>
        {away && shown.text.length > 0 && (
          <Button
            size="sm"
            className="absolute right-4 bottom-3 shadow-lg"
            onClick={() => {
              const el = scroller.current;
              if (el) el.scrollTop = el.scrollHeight;
              stuck.current = true;
              setAway(false);
            }}
          >
            Jump to latest
          </Button>
        )}
      </div>

      <div className="border-border bg-bg-surface text-text-muted flex h-6 shrink-0 items-center gap-4 border-t px-3 text-[11px]">
        <span>
          {filter.trim() ? `${shown.matched} of ${shown.kept} lines` : `${shown.kept} lines`}
          {shown.matched > SHOWN_LINES ? ` (showing the last ${SHOWN_LINES})` : ''}
        </span>
        <span className="ml-auto">
          {pod?.namespace}/{pod?.name}
        </span>
      </div>
    </div>
  );
}
