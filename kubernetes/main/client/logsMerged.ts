import type { KubeLogOptions } from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';
import type { KubeHttp } from './http';
import { startLogs, type StreamHandle, type StreamSignal } from './streams';
import { errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
export interface MergedLogSpec {
  namespace: string;
  /** `app=web,tier in (a,b)`: what `kubectl get pods -l` takes. */
  labelSelector: string;
  /** One container of every pod; absent for all of them. */
  container?: string;
  options: Omit<KubeLogOptions, 'container'>;
}

export interface MergedLogTiming {
  /** How long the first lines are held to be put in time order across pods. */
  warmupMs?: number;
  /** How often a followed log looks for pods that started since. */
  pollMs?: number;
}

/** More pods than this and the rest are left out: each is a connection to the API server. */
export const MAX_LOG_PODS = 20;
const DEFAULT_WARMUP_MS = 1000;
const DEFAULT_POLL_MS = 10_000;
/** Pods whose containers have started; a Pending pod's log is a 400. */
const READABLE_PHASES = new Set(['Running', 'Succeeded', 'Failed']);

interface Target {
  id: string;
  pod: string;
  container: string;
  label: string;
}

const TS = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z(?:\s|$)/;

/**
 * A key that sorts log lines in time order. The API trims trailing zeros off the fraction (`.12Z` is before
 * `.123Z`, but sorts after it as text), so the fraction is padded to nanoseconds.
 */
export function timeKey(line: string): string | undefined {
  const m = TS.exec(line);
  return m ? `${m[1]}.${(m[2] ?? '').padEnd(9, '0')}` : undefined;
}

const stripTime = (line: string): string => line.replace(TS, '');

interface Line {
  key?: string;
  seq: number;
  text: string;
}

/** Put lines in time order; those without a time keep their arrival place relative to each other. */
export function sortLines(lines: Line[]): Line[] {
  return [...lines].sort((a, b) =>
    a.key && b.key && a.key !== b.key ? (a.key < b.key ? -1 : 1) : a.seq - b.seq
  );
}

const enc = encodeURIComponent;

async function findTargets(http: KubeHttp, spec: MergedLogSpec): Promise<Target[]> {
  const list = await http.json<{ items?: Obj[] }>({
    path: `/api/v1/namespaces/${enc(spec.namespace)}/pods`,
    query: { labelSelector: spec.labelSelector }
  });
  const pods = (list.items ?? [])
    .filter(pod => READABLE_PHASES.has(String((pod.status as Obj | undefined)?.phase)))
    .map(pod => ({
      name: String((pod.metadata as Obj | undefined)?.name ?? ''),
      containers: ((isRecord(pod.spec) ? pod.spec.containers : []) as unknown[])
        .filter(isRecord)
        .map(c => String(c.name))
    }))
    .filter(pod => pod.name && pod.containers.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));
  const targets: Target[] = [];
  for (const pod of pods) {
    const containers = spec.container
      ? pod.containers.filter(c => c === spec.container)
      : pod.containers;
    for (const container of containers) {
      targets.push({
        id: `${pod.name}/${container}`,
        pod: pod.name,
        container,
        label: pod.containers.length > 1 && !spec.container ? `${pod.name}/${container}` : pod.name
      });
    }
  }
  return targets;
}

/**
 * The logs of every pod a selector matches, as one stream: each line is prefixed with its pod (and container,
 * when a pod has several). The lines that arrive in the first moment are put in time order across pods; after
 * that they are passed on as they come. A followed log also picks up pods that start later.
 */
export async function startMergedLogs(
  http: KubeHttp,
  spec: MergedLogSpec,
  onSignal: (signal: StreamSignal) => void,
  timing: MergedLogTiming = {}
): Promise<StreamHandle> {
  if (!/^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/.test(spec.namespace ?? '')) {
    throw new KubeApiError('That is not a namespace.');
  }
  const found = await findTargets(http, spec);
  if (found.length === 0) {
    throw new KubeApiError('No pod with a log matches that selector.', 404, 'NotFound');
  }
  const targets = found.slice(0, MAX_LOG_PODS);
  const handles = new Map<string, StreamHandle>();
  const open = new Set<string>();
  const started = new Set<string>();
  /** Logs that have ended (one can end before the call that opened it returns). */
  const done = new Set<string>();
  /** Every log has been asked for: until then the first one ending is not the end of the stream. */
  let settled = false;
  let stopped = false;
  let warm = false;
  let seq = 0;
  let held: Line[] = [];
  let timer: NodeJS.Timeout | undefined;
  let poller: NodeJS.Timeout | undefined;
  let ended = false;
  const say = (text: string) => onSignal({ kind: 'data', data: `${text}\n` });
  const widest = Math.max(...targets.map(t => t.label.length));

  const emit = (lines: Line[]) => {
    if (lines.length > 0) onSignal({ kind: 'data', data: lines.map(l => `${l.text}\n`).join('') });
  };
  const flush = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    warm = true;
    emit(sortLines(held));
    held = [];
  };
  const finish = () => {
    if (ended || stopped) return;
    ended = true;
    flush();
    if (poller) clearInterval(poller);
    onSignal({ kind: 'end' });
  };

  if (found.length > MAX_LOG_PODS) {
    say(`[darang] ${found.length} logs match; showing the first ${MAX_LOG_PODS}.`);
  }

  const begin = async (target: Target, tailLines: number | undefined) => {
    started.add(target.id);
    let partial = '';
    // A line with no time of its own (a continuation) sorts with the line before it from the same log, which
    // keeps the order a total one.
    let lastKey: string | undefined;
    const take = (line: string) => {
      const key = timeKey(line) ?? lastKey;
      lastKey = key;
      const body = spec.options.timestamps ? line : stripTime(line);
      const entry: Line = {
        key,
        seq: seq++,
        text: `${target.label.padEnd(widest)}  ${body}`
      };
      if (warm) emit([entry]);
      else held.push(entry);
    };
    try {
      const handle = await startLogs(
        http,
        { namespace: spec.namespace, name: target.pod },
        {
          ...spec.options,
          container: target.container,
          // Time order across pods needs the time of every line; it is hidden again unless asked for.
          timestamps: true,
          tailLines
        },
        signal => {
          if (signal.kind === 'data') {
            partial += signal.data;
            const parts = partial.split('\n');
            partial = parts.pop() ?? '';
            for (const line of parts) take(line);
            return;
          }
          if (partial) take(partial);
          partial = '';
          done.add(target.id);
          open.delete(target.id);
          if (settled && open.size === 0 && !spec.options.follow) finish();
        }
      );
      if (stopped) handle.stop();
      else if (!done.has(target.id)) {
        handles.set(target.id, handle);
        open.add(target.id);
      }
    } catch (err) {
      done.add(target.id);
      say(`[darang] ${target.id}: ${errorMessage(err)}`);
    }
  };

  await Promise.all(targets.map(t => begin(t, spec.options.tailLines)));
  settled = true;
  if (!stopped && !ended) timer = setTimeout(flush, timing.warmupMs ?? DEFAULT_WARMUP_MS);
  if (!stopped && !ended && open.size === 0 && !spec.options.follow) finish();

  if (spec.options.follow) {
    poller = setInterval(() => {
      void (async () => {
        try {
          const now = await findTargets(http, spec);
          for (const target of now) {
            if (started.has(target.id) || open.size >= MAX_LOG_PODS || stopped) continue;
            // A pod that is new is read from its start.
            await begin(target, undefined);
          }
        } catch {
          // The next look tries again.
        }
      })();
    }, timing.pollMs ?? DEFAULT_POLL_MS);
    poller.unref();
  }

  return {
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      if (poller) clearInterval(poller);
      for (const handle of handles.values()) handle.stop();
      handles.clear();
    }
  };
}
