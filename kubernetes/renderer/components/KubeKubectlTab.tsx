import { useCallback, useEffect, useRef, useState } from 'react';
import { Square } from 'lucide-react';
import { Button, Input } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import { useKubeStream } from '../useKubeStream';
import { typeName } from '../changeObject';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { KubectlInstallPanel } from './KubectlInstallPanel';
import { errorMessage } from '@shared/utils/errors';

const MAX_OUTPUT = 500_000;
const MAX_HISTORY = 100;

interface Entry {
  id: number;
  line: string;
  output: string;
  state: 'running' | 'done' | 'failed';
  exitCode?: number;
}

/**
 * A local `kubectl` against this cluster: one command at a time, output as it arrives. There is no terminal behind
 * it, so what needs one (`exec`, `edit`, port-forward) is refused with a pointer to the tab that does it. Off until
 * this device turns it on, because each command keeps the cluster's kubeconfig on disk while it runs.
 */
export function KubeKubectlTab({ tab }: { tab: KubeTab }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const [status, setStatus] = useState<{
    installed: boolean;
    path?: string;
    enabled: boolean;
  } | null>(null);
  const [error, setError] = useState('');
  const [line, setLine] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [recall, setRecall] = useState(-1);
  const history = useRef<string[]>([]);
  const next = useRef(1);
  const typedName = useRef<string | undefined>(undefined);
  const scroller = useRef<HTMLDivElement>(null);

  const onEvent = useCallback((event: KubeStreamEvent) => {
    setEntries(list => {
      const last = list[list.length - 1];
      if (!last || last.state !== 'running') return list;
      if (event.kind === 'data') {
        const output = (last.output + event.data).slice(-MAX_OUTPUT);
        return [...list.slice(0, -1), { ...last, output }];
      }
      const failed = !!event.reason || (event.exitCode !== undefined && event.exitCode !== 0);
      return [
        ...list.slice(0, -1),
        {
          ...last,
          output: event.reason
            ? `${last.output}${last.output.endsWith('\n') || !last.output ? '' : '\n'}${event.reason}\n`
            : last.output,
          state: failed ? 'failed' : 'done',
          exitCode: event.exitCode
        }
      ];
    });
  }, []);
  const stream = useKubeStream(clusterId, onEvent);

  const loaded = useRef(0);
  const load = useCallback(async () => {
    const mine = ++loaded.current;
    if (!clusterId) return;
    try {
      const next = await kubeApi.kubectlStatus({ id: clusterId });
      if (mine === loaded.current) setStatus(next);
    } catch (err) {
      if (mine === loaded.current) setError(errorMessage(err));
    }
  }, [clusterId]);
  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries]);

  const running = entries.some(e => e.state === 'running');

  const run = async () => {
    const text = line.trim();
    if (!text || running || !cluster) return;
    setError('');
    let confirm: string | undefined;
    if (cluster.environment === 'production') {
      if (typedName.current === undefined) {
        const typed = await typeName(
          cluster.name,
          `This is a production cluster. Type its name, ${cluster.name}, to run kubectl.`
        );
        if (typed === null) return;
        typedName.current = typed;
      }
      confirm = typedName.current;
    }
    history.current = [text, ...history.current.filter(h => h !== text)].slice(0, MAX_HISTORY);
    setRecall(-1);
    setLine('');
    const id = next.current++;
    setEntries(list => [...list, { id, line: text, output: '', state: 'running' }]);
    try {
      await stream.start(() => kubeApi.kubectlStart({ id: clusterId, line: text, confirm }));
    } catch (err) {
      setEntries(list =>
        list.map(e =>
          e.id === id ? { ...e, state: 'failed', output: `${errorMessage(err)}\n` } : e
        )
      );
    }
  };

  /**
   * Stop the running command. Stopping a stream stops listening to it too, so its end would never arrive: the entry
   * is closed here, or the tab would wait for a command that is gone.
   */
  const stop = () => {
    stream.stop();
    setEntries(list =>
      list.map(e =>
        e.state === 'running'
          ? {
              ...e,
              state: 'failed',
              output: `${e.output}${e.output && !e.output.endsWith('\n') ? '\n' : ''}Stopped.\n`
            }
          : e
      )
    );
  };

  if (!cluster) return null;

  if (!status) {
    return (
      <div className="bg-bg-base text-text-muted flex h-full w-full items-center justify-center text-xs">
        {error || 'Looking for kubectl…'}
      </div>
    );
  }

  if (!status.enabled) {
    return (
      <div className="bg-bg-base flex h-full w-full flex-col items-start gap-3 p-6">
        <h2 className="text-text-primary text-sm font-medium">
          A local kubectl for {cluster.name}
        </h2>
        <p className="text-text-secondary max-w-xl text-xs">
          This runs the <code>kubectl</code> installed on this computer against this cluster. To do
          that, each command writes the cluster’s kubeconfig, credentials included, to a private
          temporary file, and removes it when the command ends. Turning it on applies to this device
          only.
        </p>
        {!status.installed && <KubectlInstallPanel clusterId={clusterId} onInstalled={load} />}
        <Button
          variant="primary"
          size="sm"
          disabled={!status.installed}
          onClick={() =>
            void kubeApi
              .kubectlEnable({ id: clusterId, enabled: true })
              .then(load)
              .catch(err => setError(errorMessage(err)))
          }
        >
          Turn it on for this device
        </Button>
        {error && <div className="text-error text-xs">{error}</div>}
      </div>
    );
  }

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <div className="border-border flex min-h-(--header-height) shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1">
        <span className="text-text-primary text-xs font-medium">kubectl · {cluster.name}</span>
        <span className="text-text-muted text-[11px]">
          {cluster.readOnly ? 'Read-only: commands that look only. ' : ''}
          {status && !status.installed ? 'kubectl was not found on the PATH.' : status?.path}
        </span>
        <div className="ml-auto flex gap-2">
          <Button size="sm" onClick={() => setEntries([])} disabled={running}>
            Clear
          </Button>
          <Button
            size="sm"
            onClick={() =>
              void kubeApi
                .kubectlEnable({ id: clusterId, enabled: false })
                .then(load)
                .catch(err => setError(errorMessage(err)))
            }
            disabled={running}
          >
            Turn off
          </Button>
        </div>
      </div>

      {!status.installed && (
        <div className="border-border border-b p-4">
          <KubectlInstallPanel clusterId={clusterId} onInstalled={load} />
        </div>
      )}

      <div
        ref={scroller}
        className="selectable text-text-primary min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs leading-5"
        role="log"
        aria-label="kubectl output"
      >
        {entries.length === 0 && (
          <div className="text-text-muted">
            Type a command below, for example <code>get pods -A</code>. Quotes work; pipes and
            redirects do not.
          </div>
        )}
        {entries.map(entry => (
          <div key={entry.id} className="mb-3">
            <div className="text-accent">$ kubectl {entry.line}</div>
            <div className="break-all whitespace-pre-wrap">{entry.output}</div>
            {entry.state === 'running' && <div className="text-text-muted">Running…</div>}
            {entry.state === 'failed' && entry.exitCode !== undefined && (
              <div className="text-error">exit {entry.exitCode}</div>
            )}
          </div>
        ))}
      </div>

      {error && (
        <div className="text-error bg-error-muted border-border-subtle border-t px-4 py-1.5 text-xs">
          {error}
        </div>
      )}

      <form
        className="border-border bg-bg-surface flex shrink-0 items-center gap-2 border-t px-2 py-1.5"
        onSubmit={e => {
          e.preventDefault();
          void run();
        }}
      >
        <span className="text-text-muted font-mono text-xs">kubectl</span>
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            aria-label="kubectl command"
            value={line}
            onChange={e => setLine(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'ArrowUp' && history.current.length > 0) {
                e.preventDefault();
                const at = Math.min(recall + 1, history.current.length - 1);
                setRecall(at);
                setLine(history.current[at]);
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                const at = Math.max(-1, recall - 1);
                setRecall(at);
                setLine(at < 0 ? '' : history.current[at]);
              } else if (e.key === 'c' && e.ctrlKey && running) {
                e.preventDefault();
                stop();
              }
            }}
            placeholder="get pods -n default"
            autoComplete="off"
            spellCheck={false}
            // Read-only, not disabled: a disabled field takes no keys, and Ctrl-C must still reach it.
            readOnly={running}
          />
        </div>
        {running ? (
          <Button size="sm" icon={<Square size={12} />} onClick={stop}>
            Stop
          </Button>
        ) : (
          <Button size="sm" variant="primary" type="submit" disabled={!line.trim()}>
            Run
          </Button>
        )}
      </form>
    </div>
  );
}
