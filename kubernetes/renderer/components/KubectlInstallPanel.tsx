import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Tooltip } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import { openKubeTerminal } from '../openKubeTool';
import type { KubectlInstallOptions, KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';

export interface KubectlInstallPanelProps {
  clusterId: string;
  onInstalled: () => void;
}

function describePhase(phase: string, received: number, total: number): string {
  switch (phase) {
    case 'version':
      return 'Checking latest version…';
    case 'download':
      if (total > 0) {
        const mbReceived = (received / (1024 * 1024)).toFixed(1);
        const mbTotal = (total / (1024 * 1024)).toFixed(1);
        return `Downloading kubectl… (${mbReceived} MB / ${mbTotal} MB)`;
      }
      return 'Downloading kubectl…';
    case 'verify':
      return 'Verifying checksum…';
    case 'check':
      return 'Testing binary…';
    default:
      return phase ? `Phase: ${phase}` : 'Installing…';
  }
}

export function KubectlInstallPanel({ clusterId, onInstalled }: KubectlInstallPanelProps) {
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const isReadOnly = cluster?.readOnly ?? false;

  const [options, setOptions] = useState<KubectlInstallOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);

  const [installing, setInstalling] = useState(false);
  const [phase, setPhase] = useState('');
  const [received, setReceived] = useState(0);
  const [total, setTotal] = useState(0);
  const [installError, setInstallError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const activeStreamIdRef = useRef<string | null>(null);
  const isStartingRef = useRef(false);
  const mountedRef = useRef(true);
  /** Frames that arrived before the install's stream id was known (null: none is starting). */
  const queuedRef = useRef<KubeStreamEvent[] | null>(null);
  const copyTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onInstalledRef = useRef(onInstalled);
  useEffect(() => {
    onInstalledRef.current = onInstalled;
  }, [onInstalled]);

  useEffect(() => {
    let active = true;
    void kubeApi
      .kubectlInstallOptions()
      .then(opts => {
        if (active) {
          setOptions(opts);
        }
      })
      .catch(err => {
        if (active) {
          setOptionsError(errorMessage(err));
        }
      });
    return () => {
      active = false;
    };
  }, []);

  /** One frame of the running install: progress, or the end (with `reason` when it failed or was cancelled). */
  const applyEvent = useCallback((event: KubeStreamEvent) => {
    if (event.kind === 'data') {
      if (!event.data) return;
      try {
        const payload = JSON.parse(event.data.trim()) as {
          phase?: string;
          received?: number;
          total?: number;
        };
        if (payload.phase) setPhase(payload.phase);
        if (typeof payload.received === 'number') setReceived(payload.received);
        if (typeof payload.total === 'number') setTotal(payload.total);
      } catch {
        // ignore non-json frames
      }
    } else {
      activeStreamIdRef.current = null;
      setInstalling(false);
      if (event.reason) {
        setInstallError(event.reason);
      } else {
        onInstalledRef.current();
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const unsub = kubeApi.onStreamEvent((event: KubeStreamEvent) => {
      // The main process starts sending before the answer to `kubectlInstall` (which carries the stream's id) reaches
      // this window, and a quick failure ends the stream at once: frames wait here until the id is known.
      if (!activeStreamIdRef.current) {
        queuedRef.current?.push(event);
        return;
      }
      if (event.streamId !== activeStreamIdRef.current) return;
      applyEvent(event);
    });

    return () => {
      unsub();
      queuedRef.current = null;
      if (activeStreamIdRef.current) {
        const streamId = activeStreamIdRef.current;
        activeStreamIdRef.current = null;
        void kubeApi.kubectlInstallCancel({ streamId });
      }
    };
  }, [applyEvent]);

  useEffect(() => {
    return () => {
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
    };
  }, []);

  const handleStartInstall = useCallback(async () => {
    if (isStartingRef.current || installing) return;
    isStartingRef.current = true;
    setInstallError(null);
    setPhase('');
    setReceived(0);
    setTotal(0);
    setInstalling(true);
    queuedRef.current = [];
    try {
      const res = await kubeApi.kubectlInstall();
      if (!mountedRef.current) {
        // The panel went away while the install was starting: nothing is left to watch it, so it must not run on.
        void kubeApi.kubectlInstallCancel({ streamId: res.streamId });
        return;
      }
      const early = (queuedRef.current ?? []).filter(e => e.streamId === res.streamId);
      queuedRef.current = null;
      activeStreamIdRef.current = res.streamId;
      for (const frame of early) {
        if (activeStreamIdRef.current !== res.streamId) break;
        applyEvent(frame);
      }
    } catch (err) {
      queuedRef.current = null;
      activeStreamIdRef.current = null;
      setInstalling(false);
      setInstallError(errorMessage(err));
    } finally {
      isStartingRef.current = false;
    }
  }, [installing, applyEvent]);

  const handleCancel = useCallback(async () => {
    const streamId = activeStreamIdRef.current;
    if (!streamId) return;
    try {
      await kubeApi.kubectlInstallCancel({ streamId });
    } catch (err) {
      // The error is shown beside the progress, which stays: the install may still be running.
      setInstallError(errorMessage(err));
    }
  }, []);

  const handleCopy = useCallback(async (id: string, command: string) => {
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(command);
      }
      setCopiedId(id);
      if (copyTimeoutRef.current) {
        clearTimeout(copyTimeoutRef.current);
      }
      copyTimeoutRef.current = setTimeout(() => {
        setCopiedId(current => (current === id ? null : current));
      }, 1500);
    } catch {
      // clipboard access error ignored
    }
  }, []);

  if (optionsError) {
    return <div className="text-error text-xs">{optionsError}</div>;
  }

  if (!options) {
    return <div className="text-text-muted text-xs">Loading installation options…</div>;
  }

  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((received / total) * 100))) : 0;

  return (
    <div className="flex flex-col items-start gap-4">
      {options.managed && (
        <div className="text-text-secondary text-xs">
          <span>App-managed kubectl {options.managed.version}</span>
          <span className="text-text-muted ml-2 font-mono text-[11px]">{options.managed.path}</span>
        </div>
      )}

      {options.supported ? (
        <div className="flex flex-col items-start gap-2">
          {installing ? (
            <div className="flex w-full max-w-md flex-col gap-2">
              <div className="flex items-center justify-between text-xs">
                <span className="text-text-secondary">{describePhase(phase, received, total)}</span>
                <span className="text-text-muted font-mono text-[11px]">{phase}</span>
              </div>
              <div
                role="progressbar"
                aria-label="kubectl installation progress"
                aria-valuenow={total > 0 ? percent : undefined}
                aria-valuemin={0}
                aria-valuemax={100}
                className="bg-bg-hover h-1.5 w-full overflow-hidden rounded-full"
              >
                {total > 0 ? (
                  <div
                    className="bg-accent h-full rounded-full transition-[width] duration-150"
                    style={{ width: `${percent}%` }}
                  />
                ) : (
                  <div className="bg-accent h-full w-1/3 animate-pulse rounded-full" />
                )}
              </div>
              {installError && <div className="text-error text-xs">{installError}</div>}
              <div>
                <Button size="sm" variant="secondary" onClick={() => void handleCancel()}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : installError ? (
            <div className="flex flex-col items-start gap-2">
              <div className="text-error text-xs">{installError}</div>
              <Button size="sm" variant="primary" onClick={() => void handleStartInstall()}>
                Retry
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="primary" onClick={() => void handleStartInstall()}>
              Download and install kubectl
            </Button>
          )}
        </div>
      ) : (
        options.unsupportedReason && (
          <div className="text-warning text-xs">{options.unsupportedReason}</div>
        )
      )}

      {options.commands.length > 0 && (
        <div className="flex w-full max-w-2xl flex-col gap-3">
          <h3 className="text-text-primary text-xs font-semibold">Or install it yourself</h3>
          <p className="text-text-secondary text-xs">
            Run in terminal opens a terminal on this cluster and types the command for you; you
            press nothing else, and a command that needs sudo asks for your password in that
            terminal.
          </p>
          <div className="flex flex-col gap-3">
            {options.commands.map(cmd => (
              <div
                key={cmd.id}
                className="border-border bg-bg-surface flex flex-col gap-2 rounded border p-3"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-text-primary text-xs font-medium">{cmd.label}</span>
                    {cmd.needsAdmin && <Badge variant="warning">needs sudo</Badge>}
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleCopy(cmd.id, cmd.command)}
                    >
                      {copiedId === cmd.id ? 'Copied' : 'Copy'}
                    </Button>
                    {isReadOnly ? (
                      <Tooltip content="A read-only cluster has no terminal; copy the command and run it in your own terminal">
                        <span tabIndex={0} className="inline-block">
                          <Button size="sm" disabled>
                            Run in terminal
                          </Button>
                        </span>
                      </Tooltip>
                    ) : (
                      <Button
                        size="sm"
                        onClick={() => openKubeTerminal(clusterId, { run: cmd.command })}
                      >
                        Run in terminal
                      </Button>
                    )}
                  </div>
                </div>
                <pre className="selectable bg-bg-base border-border text-text-primary rounded border p-2 font-mono text-xs break-all whitespace-pre-wrap select-text">
                  {cmd.command}
                </pre>
                {cmd.note && <div className="text-text-muted text-[11px]">{cmd.note}</div>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
