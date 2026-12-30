import { useCallback, useEffect, useRef } from 'react';
import { kubeApi } from './kube.api';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-stream');

export interface KubeStreamControls {
  /**
   * Start a stream with `open` (which asks main for it) and give its events to `onEvent`. The first events of a
   * stream can arrive before the answer that names it; they are kept until it does. Anything already running
   * through this hook is stopped first.
   */
  start: (open: () => Promise<{ streamId: string }>) => Promise<void>;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  stop: () => void;
}

interface StreamRun {
  streamId: string | null;
  stop: () => void;
  /** The size the terminal took while its shell was still opening. */
  resizedTo?: { cols: number; rows: number };
}

function resizeStream(
  clusterId: string,
  streamId: string,
  size: { cols: number; rows: number }
): void {
  void bestEffort(kubeApi.streamResize({ id: clusterId, streamId, ...size }), 'resize stream', log);
}

/**
 * One log or shell of one cluster, tied to the component's life: it stops when the component unmounts, and
 * when a new one starts in its place. `onEvent` is read through a ref, so it may change on every render.
 */
export function useKubeStream(
  clusterId: string,
  onEvent: (event: KubeStreamEvent) => void
): KubeStreamControls {
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  }, [onEvent]);
  const current = useRef<StreamRun | null>(null);
  /** Bumped by every start and stop, so a start that is overtaken does not leave a stream behind. */
  const generation = useRef(0);

  const stop = useCallback(() => {
    generation.current++;
    const running = current.current;
    current.current = null;
    running?.stop();
  }, []);

  const start = useCallback<KubeStreamControls['start']>(
    async open => {
      stop();
      const mine = generation.current;
      const queued: KubeStreamEvent[] = [];
      const run: StreamRun = { streamId: null, stop: () => undefined };
      const off = kubeApi.onStreamEvent(event => {
        if (event.id !== clusterId) return;
        if (run.streamId === null) queued.push(event);
        else if (event.streamId === run.streamId) handler.current(event);
      });
      run.stop = () => {
        off();
        if (run.streamId)
          void bestEffort(kubeApi.streamStop(clusterId, run.streamId), 'stop stream', log);
      };
      current.current = run;
      try {
        const { streamId } = await open();
        if (mine !== generation.current) {
          // Overtaken while it was opening: let go of what was opened.
          void bestEffort(kubeApi.streamStop(clusterId, streamId), 'stop overtaken stream', log);
          off();
          return;
        }
        run.streamId = streamId;
        if (run.resizedTo) resizeStream(clusterId, streamId, run.resizedTo);
        for (const event of queued.splice(0)) {
          if (event.streamId === streamId) handler.current(event);
        }
      } catch (err) {
        if (current.current === run) current.current = null;
        off();
        throw err;
      }
    },
    [clusterId, stop]
  );

  const write = useCallback(
    (data: string) => {
      const id = current.current?.streamId;
      if (id)
        void bestEffort(
          kubeApi.streamWrite({ id: clusterId, streamId: id, data }),
          'write to stream',
          log
        );
    },
    [clusterId]
  );
  const resize = useCallback(
    (cols: number, rows: number) => {
      const run = current.current;
      if (run?.streamId) resizeStream(clusterId, run.streamId, { cols, rows });
      else if (run) run.resizedTo = { cols, rows };
    },
    [clusterId]
  );

  useEffect(() => stop, [stop]);

  return { start, write, resize, stop };
}
