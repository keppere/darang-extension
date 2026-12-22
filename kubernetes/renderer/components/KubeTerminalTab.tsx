import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { hostDialogs } from '@host/renderer/dialogs';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { useActivationFocus } from '@host/renderer/launcherApps';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import '@xterm/xterm/css/xterm.css';
import { Button, Input } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import { renameTab } from '@host/renderer/tabs';
import { updateKubeToolArgs } from '../kubeTabs';
import { useKubeLiveStreamsStore } from '../kubeLiveStreams.store';
import { useSettingsStore, matchesShortcut } from '@host/renderer/settings';
import { isMac } from '@host/renderer/platform';
import type { KubeTab } from '../kubeTabs';
import {
  terminalFontFamily,
  terminalTheme,
  sanitizeTerminalTitle,
  terminalKeyAction,
  terminalTabTitle,
  attachCursorClick,
  TerminalFindBar,
  pasteNeedsConfirm,
  pastePreview,
  pastedLines,
  sanitizePaste
} from '@host/renderer/terminal';
import { useKubeStream, type KubeStreamControls } from '../useKubeStream';
import { openKubeKubectl } from '../openKubeTool';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-terminal');

type Phase = 'loading' | 'off' | 'refused' | 'confirm' | 'starting' | 'ready' | 'ended' | 'error';

/**
 * A local cluster terminal: a real local shell whose `kubectl` communicates with this cluster.
 * The credentials live in a private temporary kubeconfig file while the tab is open.
 */
export function KubeTerminalTab({ tab, isActive }: { tab: KubeTab; isActive: boolean }) {
  const clusterId = tab.kubeClusterId ?? '';
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  const active = isActive;

  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  /** Set while the find bar is open: the terminal's search addon, as it was when the bar opened. */
  const [find, setFind] = useState<{ search: SearchAddon | null } | null>(null);
  const baseTitle = useRef(tab.title);

  const [phase, setPhase] = useState<Phase>('loading');

  // Closing the tab while the session runs asks first (`guardKubeStreamClose`).
  const tabId = tab.id;
  const sessionLive = phase === 'ready' || phase === 'starting';
  useEffect(() => {
    useKubeLiveStreamsStore.getState().setLive(tabId, sessionLive ? 'terminal' : null);
    return () => useKubeLiveStreamsStore.getState().setLive(tabId, null);
  }, [tabId, sessionLive]);
  const [refusedReason, setRefusedReason] = useState('');
  const [message, setMessage] = useState('');
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [typed, setTyped] = useState('');
  const confirmed = useRef('');
  // Read when something happens (a paste, a quiet moment in the output), so they hold the latest as of the last commit.
  const environmentRef = useRef(cluster?.environment);
  const environment = cluster?.environment;
  useEffect(() => {
    environmentRef.current = environment;
  }, [environment]);

  const runCommandRef = useRef(tab.kubeToolArgs?.runCommand);
  const runCommand = tab.kubeToolArgs?.runCommand;
  useEffect(() => {
    runCommandRef.current = runCommand;
  }, [runCommand]);
  const streamRef = useRef<KubeStreamControls | null>(null);
  const hasTypedRunCommand = useRef(false);
  const firstDataTimestamp = useRef<number | null>(null);
  const quietTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const maxTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const executeRunCommand = useCallback(() => {
    if (quietTimer.current) {
      clearTimeout(quietTimer.current);
      quietTimer.current = null;
    }
    if (maxTimer.current) {
      clearTimeout(maxTimer.current);
      maxTimer.current = null;
    }
    if (hasTypedRunCommand.current) return;
    hasTypedRunCommand.current = true;
    const cmd = runCommandRef.current;
    if (!cmd) return;
    streamRef.current?.write(`${cmd}\r`);
    updateKubeToolArgs(tab.id, args => (args ? { ...args, runCommand: undefined } : undefined));
  }, [tab.id]);

  const onEvent = useCallback(
    (event: KubeStreamEvent) => {
      const term = termRef.current;
      if (event.kind === 'data') {
        term?.write(event.data);
        if (runCommandRef.current && !hasTypedRunCommand.current) {
          if (firstDataTimestamp.current === null) {
            firstDataTimestamp.current = Date.now();
            maxTimer.current = setTimeout(executeRunCommand, 4000);
          }
          if (quietTimer.current) clearTimeout(quietTimer.current);
          quietTimer.current = setTimeout(executeRunCommand, 400);
        }
        return;
      }
      const code = event.exitCode ?? 0;
      const line = event.reason ?? `The shell ended (exit code ${code})`;
      term?.write(`\r\n\x1b[2m[${line}]\x1b[0m\r\n`);
      setExitCode(code);
      setPhase(event.reason ? 'error' : 'ended');
      setMessage(event.reason ?? '');
    },
    [executeRunCommand]
  );

  const { start, write, resize, stop } = useKubeStream(clusterId, onEvent);
  useEffect(() => {
    streamRef.current = { start, write, resize, stop };
  }, [start, write, resize, stop]);
  // The terminal is made once per tab; what it sends and stops goes through the latest of these.
  const writeToStream = useEffectEvent((data: string) => write(data));
  const resizeStream = useEffectEvent((cols: number, rows: number) => resize(cols, rows));
  const stopStream = useEffectEvent(() => stop());
  const isReady = useEffectEvent(() => phase === 'ready');

  const open = useCallback(async () => {
    const term = termRef.current;
    if (!term || !clusterId) return;
    term.reset();
    setPhase('starting');
    setMessage('');
    try {
      await start(() =>
        kubeApi.terminalOpen({
          id: clusterId,
          cols: term.cols || 80,
          rows: term.rows || 24,
          ...(confirmed.current ? { confirm: confirmed.current } : {})
        })
      );
      setPhase('ready');
    } catch (err) {
      setPhase('error');
      setMessage(errorMessage(err));
    }
  }, [clusterId, start]);
  const openShell = useEffectEvent(() => open());

  // Read terminalStatus on mount. A production cluster waits for its name; everything else opens at once. This does not
  // depend on the typed name: confirming opens the shell itself (`confirmNow`), so it is not opened twice.
  useEffect(() => {
    let current = true;
    kubeApi
      .terminalStatus({ id: clusterId })
      .then(res => {
        if (!current) return;
        if (res.refused) {
          setRefusedReason(res.refused);
          setPhase('refused');
        } else if (!res.enabled) {
          setPhase('off');
        } else if (res.production && !confirmed.current) {
          setPhase('confirm');
        } else {
          void openShell();
        }
      })
      .catch(err => {
        if (!current) return;
        setPhase('error');
        setMessage(errorMessage(err));
      });
    return () => {
      current = false;
    };
  }, [clusterId]);

  const enable = async () => {
    try {
      await kubeApi.terminalEnable({ id: clusterId, enabled: true });
      const next = await kubeApi.terminalStatus({ id: clusterId });
      if (next.refused) {
        setRefusedReason(next.refused);
        setPhase('refused');
      } else if (!next.enabled) {
        setPhase('off');
      } else if (next.production && !confirmed.current) {
        setPhase('confirm');
      } else {
        void open();
      }
    } catch (err) {
      setMessage(errorMessage(err));
    }
  };

  const confirmNow = () => {
    confirmed.current = typed.trim();
    void open();
  };

  const restart = () => {
    firstDataTimestamp.current = null;
    void open();
  };

  const pasteText = useCallback(async (raw: string) => {
    const term = termRef.current;
    if (!term || !raw) return;
    const { text, removed } = sanitizePaste(raw);
    if (!text) return;
    if (removed > 0) {
      const ok = await hostDialogs.confirm({
        title: 'The clipboard holds hidden control characters',
        message: `${removed} invisible control character${removed === 1 ? '' : 's'} would have been typed along with the text. They will be removed; paste what is left?\n\n${pastePreview(text)}`,
        confirmText: 'Paste without them',
        isDangerous: true
      });
      if (!ok) return;
    }
    const guard = useSettingsStore.getState().terminalPasteGuard;
    if (pasteNeedsConfirm(text, guard, environmentRef.current)) {
      const lines = pastedLines(text).length;
      const ok = await hostDialogs.confirm({
        title: lines === 1 ? 'Paste and run this line?' : `Paste ${lines} lines?`,
        message: `Each line may run as a command:\n\n${pastePreview(text)}`,
        confirmText: 'Paste',
        isDangerous: environmentRef.current === 'production'
      });
      if (!ok) return;
    }
    term.paste(text);
    term.focus();
  }, []);

  // One terminal per mounted tab
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const prefs = useSettingsStore.getState();
    const term = new Terminal({
      fontFamily: terminalFontFamily(el),
      fontSize: Number(prefs.terminalFontSize),
      cursorStyle: prefs.terminalCursorStyle,
      cursorBlink: prefs.terminalCursorBlink === 'on',
      scrollback: Number(prefs.terminalScrollback),
      allowProposedApi: true,
      theme: terminalTheme(el),
      macOptionIsMeta: false,
      altClickMovesCursor: prefs.terminalClickToMoveCursor !== 'off',
      rightClickSelectsWord: false
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    term.loadAddon(new Unicode11Addon());
    const search = new SearchAddon();
    searchRef.current = search;
    term.loadAddon(search);
    term.loadAddon(new WebLinksAddon());
    term.unicode.activeVersion = '11';
    term.open(el);

    term.attachCustomKeyEventHandler(event => {
      const settings = useSettingsStore.getState();
      const action = terminalKeyAction(event, {
        isMac,
        ctrlC: settings.terminalCtrlC,
        hasSelection: term.hasSelection(),
        isAppShortcut:
          matchesShortcut(event, settings.launcherShortcut) ||
          matchesShortcut(event, settings.actionsShortcut)
      });
      if (action === 'pass') return true;
      if (action === 'app') return false;
      event.preventDefault();
      if (action === 'copy') {
        const text = term.getSelection();
        if (text) void bestEffort(navigator.clipboard.writeText(text), 'copy selection', log);
        term.clearSelection();
      } else if (action === 'find') {
        setFind({ search: searchRef.current });
      } else if (action === 'paste') {
        void bestEffort(navigator.clipboard.readText(), 'read clipboard', log).then(text =>
          pasteText(text ?? '')
        );
      }
      return false;
    });

    const stopAtTerminal = (event: KeyboardEvent) => {
      const settings = useSettingsStore.getState();
      if (
        matchesShortcut(event, settings.launcherShortcut) ||
        matchesShortcut(event, settings.actionsShortcut)
      ) {
        return;
      }
      event.stopPropagation();
    };
    el.addEventListener('keydown', stopAtTerminal);

    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void pasteText(event.clipboardData?.getData('text/plain') ?? '');
    };
    el.addEventListener('paste', onPaste, true);

    let pendingTitle = '';
    let titleTimer: ReturnType<typeof setTimeout> | null = null;
    const title = term.onTitleChange(raw => {
      pendingTitle = raw;
      if (titleTimer) return;
      titleTimer = setTimeout(() => {
        titleTimer = null;
        renameTab(tab.id, terminalTabTitle(baseTitle.current, sanitizeTerminalTitle(pendingTitle)));
      }, 250);
    });

    const input = term.onData(data => writeToStream(data));
    const resize = term.onResize(({ cols, rows }) => resizeStream(cols, rows));
    const disposeCursorClick = attachCursorClick(
      term,
      el,
      () => ({
        mode: useSettingsStore.getState().terminalClickToMoveCursor,
        canSend: isReady()
      }),
      data => writeToStream(data)
    );
    const unsubscribeSettings = useSettingsStore.subscribe((next, prev) => {
      if (next.terminalClickToMoveCursor !== prev.terminalClickToMoveCursor) {
        term.options.altClickMovesCursor = next.terminalClickToMoveCursor !== 'off';
      }
    });

    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (el.clientWidth > 0 && el.clientHeight > 0) fit.fit();
      });
    };
    const observer = new ResizeObserver(refit);
    observer.observe(el);
    refit();

    const themeObserver = new MutationObserver(() => {
      term.options.theme = terminalTheme(el);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style', 'class']
    });

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      themeObserver.disconnect();
      unsubscribeSettings();
      disposeCursorClick();
      el.removeEventListener('keydown', stopAtTerminal);
      el.removeEventListener('paste', onPaste, true);
      input.dispose();
      resize.dispose();
      title.dispose();
      if (titleTimer) clearTimeout(titleTimer);
      if (quietTimer.current) {
        clearTimeout(quietTimer.current);
        quietTimer.current = null;
      }
      if (maxTimer.current) {
        clearTimeout(maxTimer.current);
        maxTimer.current = null;
      }
      searchRef.current = null;
      stopStream();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      setPhase('loading');
    };
  }, [tab.id, pasteText]);

  useEffect(() => {
    if (!active) return;
    const term = termRef.current;
    if (!term) return;
    requestAnimationFrame(() => fitRef.current?.fit());
    const hook = {
      text: () => {
        const buffer = term.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < buffer.length; i++) {
          lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
        }
        return lines.join('\n');
      },
      status: () => phase
    };
    window.e2eTerminal = hook;
    return () => {
      if (window.e2eTerminal === hook) delete window.e2eTerminal;
    };
  }, [active, phase]);
  useActivationFocus(
    active,
    () => {
      const frame = requestAnimationFrame(() => termRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    },
    phase
  );

  const transcript = () => {
    const buffer = termRef.current?.buffer.active;
    if (!buffer) return '';
    const lines: string[] = [];
    for (let i = 0; i < buffer.length; i++)
      lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
    while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
    return lines.join('\n');
  };

  const saveTranscript = async () => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const base = `${cluster?.name ?? 'terminal'}-${stamp}`.replace(/[^\w.-]+/g, '_');
    const filePath = await bestEffort(
      showSaveFileDialog({
        defaultPath: `${base}.log`,
        filters: [{ name: 'Session logs', extensions: ['log', 'txt'] }]
      }),
      'show the save dialog',
      log
    );
    if (!filePath) return;
    try {
      await writeLocalFile(filePath, `${transcript()}\n`);
    } catch (err) {
      // The shell is fine: only say what went wrong, and do not offer to restart it.
      setMessage(`Could not save the session: ${errorMessage(err)}`);
    }
  };

  return (
    <div className="bg-bg-app relative flex h-full w-full flex-col">
      <div className="border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-3">
        <span className="text-text-primary truncate text-xs font-medium">
          Terminal{cluster ? ` · ${cluster.name}` : ''}
        </span>
        <div className="ml-auto flex items-center gap-2">
          {phase === 'starting' && <span className="text-text-muted text-xs">Opening…</span>}
          <Button
            size="sm"
            onClick={() => setFind({ search: searchRef.current })}
            title="Find in the terminal"
          >
            Find
          </Button>
          <Button
            size="sm"
            onClick={() => void saveTranscript()}
            title="Save what the terminal shows to a file"
          >
            Save output…
          </Button>
          {phase === 'error' && (
            <Button size="sm" onClick={restart}>
              Retry
            </Button>
          )}
        </div>
      </div>

      {phase === 'ended' && (
        <div className="text-text-secondary bg-bg-surface border-border-subtle flex items-center justify-between border-b px-4 py-2 text-xs">
          <span>The shell ended (exit code {exitCode ?? 0})</span>
          <Button size="sm" onClick={restart}>
            Restart
          </Button>
        </div>
      )}

      {message && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {message}
        </div>
      )}

      {phase === 'off' && (
        <div className="bg-bg-base absolute inset-x-0 top-(--header-height) bottom-0 z-10 flex items-start justify-center p-8">
          <div className="border-border-subtle bg-bg-elevated flex w-full max-w-md flex-col gap-3 rounded-md border p-4">
            <div className="text-text-primary text-sm font-semibold">
              A cluster terminal for {cluster?.name ?? 'this cluster'}
            </div>
            <div className="text-text-secondary text-xs">
              The shell keeps the cluster’s credentials in a private temporary file for as long as
              the tab is open. Turning it on applies to this device only.
            </div>
            <Button
              variant="primary"
              size="sm"
              className="self-start"
              onClick={() => void enable()}
            >
              Turn it on for this device
            </Button>
          </div>
        </div>
      )}

      {phase === 'refused' && (
        <div className="bg-bg-base absolute inset-x-0 top-(--header-height) bottom-0 z-10 flex items-start justify-center p-8">
          <div className="border-border-subtle bg-bg-elevated flex w-full max-w-md flex-col gap-3 rounded-md border p-4">
            <div className="text-text-primary text-sm font-semibold">Terminal is not available</div>
            <div className="text-text-secondary text-xs">
              {refusedReason || 'Opening a terminal is not permitted on this cluster.'}
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                onClick={() => {
                  if (clusterId) openKubeKubectl(clusterId);
                }}
              >
                Open kubectl tab
              </Button>
            </div>
          </div>
        </div>
      )}

      {phase === 'confirm' && (
        <div className="bg-bg-base absolute inset-x-0 top-(--header-height) bottom-0 z-10 flex items-start justify-center p-8">
          <div className="border-border-subtle bg-bg-elevated flex w-full max-w-md flex-col gap-3 rounded-md border p-4">
            <div className="text-text-primary text-sm font-semibold">
              Open a terminal on a production cluster
            </div>
            <div className="text-text-secondary text-xs">
              Type the cluster&apos;s name, <b>{cluster?.name}</b>, to open a terminal.
            </div>
            <Input
              size="sm"
              value={typed}
              onChange={e => setTyped(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && typed.trim() === cluster?.name) confirmNow();
              }}
              aria-label="Cluster name"
              autoComplete="off"
              spellCheck={false}
            />
            <Button
              size="sm"
              className="self-start"
              disabled={typed.trim() !== cluster?.name}
              onClick={confirmNow}
            >
              Open terminal
            </Button>
          </div>
        </div>
      )}

      <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden p-1" />
      {find && (
        <TerminalFindBar
          search={find.search}
          onClose={() => {
            setFind(null);
            searchRef.current?.clearDecorations();
            termRef.current?.clearSelection();
            termRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
