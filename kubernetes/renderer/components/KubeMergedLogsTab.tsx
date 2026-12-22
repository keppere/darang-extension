import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { Button, Input, Select, Toggle } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import type { KubeTab } from '../kubeTabs';
import { useKubeStream } from '../useKubeStream';
import { useLogBuffer } from '../useLogBuffer';
import { filterLines, nameColour, splitMergedLine } from '../logLines';
import { HighlightedText, LogToolbarActions } from './LogToolbarActions';
import { errorMessage } from '@shared/utils/errors';

const SHOWN_LINES = 2_000;
const TAILS = [
  { value: '100', label: 'Last 100 lines each' },
  { value: '500', label: 'Last 500 lines each' },
  { value: '2000', label: 'Last 2,000 lines each' }
];

/**
 * The logs of every pod of a Deployment, StatefulSet, DaemonSet, Job or Service as one stream, each line marked with
 * its pod. The first lines are put in time order across pods; a followed log also picks up pods that start later.
 */
export function KubeMergedLogsTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const selector = tab.kubeToolArgs?.selector;
  const namespace = selector?.namespace;
  const labelSelector = selector?.labelSelector;
  const { onEvent, reset, clear, fail, all, version, status, message } = useLogBuffer();
  const { start, stop } = useKubeStream(clusterId, onEvent);

  const [follow, setFollow] = useState(true);
  const [timestamps, setTimestamps] = useState(false);
  const [wrap, setWrap] = useState(true);
  const [tail, setTail] = useState('500');
  const [filter, setFilter] = useState('');
  const [restart, setRestart] = useState(0);
  const scroller = useRef<HTMLDivElement>(null);
  const stuck = useRef(true);

  useEffect(() => {
    if (namespace === undefined || labelSelector === undefined || !clusterId) return;
    reset();
    stuck.current = true;
    start(() =>
      kubeApi.logsSelectorStart({
        id: clusterId,
        namespace,
        labelSelector,
        options: { follow, previous: false, timestamps, tailLines: Number(tail) }
      })
    ).catch(err => fail(errorMessage(err)));
    return () => stop();
  }, [
    clusterId,
    namespace,
    labelSelector,
    follow,
    timestamps,
    tail,
    restart,
    reset,
    fail,
    start,
    stop
  ]);

  const shown = useMemo(() => {
    void version;
    const kept = all();
    const matched = filterLines(kept, filter);
    return { text: matched.slice(-SHOWN_LINES), matched: matched.length, kept: kept.length };
  }, [version, filter, all]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  // A label such as app.kubernetes.io/name=web holds characters a file name cannot.
  const defaultFileName = `${(selector?.label ?? 'workload').replace(/[\\/:*?"<>|=\s]+/g, '-')}-logs.log`;

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-nowrap items-center gap-2 overflow-x-auto border-b px-2 py-1">
        <span className="text-text-primary text-xs font-medium">{selector?.label}</span>
        <div className="w-44 shrink-0">
          <Select
            size="sm"
            aria-label="How much"
            value={tail}
            onChange={e => setTail(e.target.value)}
            options={TAILS}
          />
        </div>
        <div className="w-56 min-w-0">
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
          label="Timestamps"
          checked={timestamps}
          onChange={e => setTimestamps(e.target.checked)}
        />
        <LogToolbarActions
          lines={shown.text}
          fileName={defaultFileName}
          wrap={wrap}
          onWrapChange={setWrap}
          onError={err => fail(err.message)}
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
          <Button size="sm" onClick={clear}>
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

      <div
        ref={scroller}
        className="selectable text-text-primary min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-5"
        role="log"
        aria-label="Merged log"
        onScroll={e => {
          const el = e.currentTarget;
          stuck.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
      >
        {shown.text.length === 0 && (
          <div className="text-text-muted">
            {status === 'streaming'
              ? 'Waiting for the pods to write…'
              : filter.trim()
                ? 'No line matches.'
                : 'There is nothing in these logs.'}
          </div>
        )}
        {shown.text.map((line, i) => {
          const { who, text } = splitMergedLine(line);
          return (
            <div key={i} className={wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'}>
              {who && (
                <span className={`${nameColour(who)} mr-2`}>
                  <HighlightedText text={who} filter={filter} />
                </span>
              )}
              <HighlightedText text={text} filter={filter} />
            </div>
          );
        })}
      </div>

      <div className="border-border bg-bg-surface text-text-muted flex h-6 shrink-0 items-center gap-4 border-t px-3 text-[11px]">
        <span>
          {filter.trim() ? `${shown.matched} of ${shown.kept} lines` : `${shown.kept} lines`}
          {shown.matched > SHOWN_LINES ? ` (showing the last ${SHOWN_LINES})` : ''}
        </span>
        <span className="ml-auto">
          {selector?.namespace}/{selector?.labelSelector}
        </span>
      </div>
    </div>
  );
}
