import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { editSavedConnection } from '@host/renderer/uiState';
import { hostDialogs } from '@host/renderer/dialogs';
import { showSaveFileDialog, writeLocalFile } from '@host/renderer/files';
import { useActivationFocus } from '@host/renderer/launcherApps';
import { renameTab } from '@host/renderer/tabs';
import { setKubeContainer as setContainer } from '../kubeTabs';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { Button, Input, Select } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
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
import { useKubeStream } from '../useKubeStream';
import { containerNotRunning, podContainers } from '../podContainers';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { errorMessage } from '@shared/utils/errors';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('kube-shell');

/** A shell that exists: bash where the image has it, else sh. */
const SHELL = ['sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi'];

type Phase = 'gate' | 'starting' | 'ready' | 'ended' | 'error';

/**
 * A shell in a pod's container. A read-only cluster refuses it (and the cluster's own process refuses it
 * too); a production one asks for its name first. The session is live: it ends when the tab closes, and the tab
 * is never restored.
 */
export function KubeShellTab({ tab, isActive }: { tab: KubeTab; isActive: boolean }) {
  const clusterId = tab.kubeClusterId ?? '';
  const pod = tab.kubeObject;
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));

  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const searchRef = useRef<SearchAddon | null>(null);
  /** Set while the find bar is open: the terminal's search addon, as it was when the bar opened. */
  const [find, setFind] = useState<{ search: SearchAddon | null } | null>(null);
  /** The tab's own title, before the shell sets one. */
  const baseTitle = useRef(tab.title);
  const [containers, setContainers] = useState<string[]>([]);
  /** The pod as last read, to say why a container that is not running has no shell. */
  const podJson = useRef<unknown>(null);
  const [phase, setPhase] = useState<Phase>('gate');

  // Closing the tab while the session runs asks first (`guardKubeStreamClose`).
  const tabId = tab.id;
  const sessionLive = phase === 'ready' || phase === 'starting';
  useEffect(() => {
    useKubeLiveStreamsStore.getState().setLive(tabId, sessionLive ? 'shell' : null);
    return () => useKubeLiveStreamsStore.getState().setLive(tabId, null);
  }, [tabId, sessionLive]);
  const [message, setMessage] = useState('');
  const [typed, setTyped] = useState('');
  /** The name was typed for a production cluster, so the gate is open. */
  const [named, setNamed] = useState(false);
  /** The name the user typed for a production cluster; kept for a reconnect, never stored. */
  const confirmed = useRef('');
  const environmentRef = useRef(cluster?.environment);
  const environment = cluster?.environment;
  useEffect(() => {
    environmentRef.current = environment;
  }, [environment]);

  const needsName = cluster?.environment === 'production';
  const refused = !!cluster?.readOnly;
  const container = tab.kubeContainer;

  const onEvent = useCallback((event: KubeStreamEvent) => {
    const term = termRef.current;
    if (event.kind === 'data') {
      term?.write(event.data);
      return;
    }
    const line =
      event.reason ??
      (typeof event.exitCode === 'number' && event.exitCode !== 0
        ? `Exited with ${event.exitCode}.`
        : 'Session ended.');
    term?.write(`\r\n\x1b[2m[${line}]\x1b[0m\r\n`);
    setPhase(event.reason ? 'error' : 'ended');
    setMessage(event.reason ?? '');
  }, []);
  const { start, write, resize, stop } = useKubeStream(clusterId, onEvent);
  // The terminal is made once per tab; what it sends and stops goes through the latest of these.
  const writeToStream = useEffectEvent((data: string) => write(data));
  const resizeStream = useEffectEvent((cols: number, rows: number) => resize(cols, rows));
  const stopStream = useEffectEvent(() => stop());
  const isReady = useEffectEvent(() => phase === 'ready');

  /** The container the running (or last) shell is in, so choosing another opens another shell. */
  const openedFor = useRef<string | undefined>(undefined);
  /** Whether this mount has opened its shell (or tried to). */
  const started = useRef(false);

  const open = useCallback(async () => {
    const term = termRef.current;
    if (!term || !pod || !container) return;
    openedFor.current = container;
    term.reset();
    let blocked = containerNotRunning(podJson.current, container);
    if (blocked) {
      // The pod may have started since it was read (a Reconnect): look again before saying no.
      try {
        podJson.current = JSON.parse(
          await kubeApi.object({ id: clusterId, ref: pod, format: 'json' })
        );
        blocked = containerNotRunning(podJson.current, container);
      } catch {
        // keep what was said
      }
    }
    if (blocked) {
      // No need to ask the cluster: it would only say `container not found`.
      term.write(`\x1b[2m[${blocked}]\x1b[0m\r\n`);
      setPhase('error');
      setMessage(blocked);
      return;
    }
    setPhase('starting');
    setMessage('');
    try {
      await start(() =>
        kubeApi.execStart({
          id: clusterId,
          pod: { namespace: pod.namespace ?? '', name: pod.name },
          options: { container, command: SHELL, cols: term.cols, rows: term.rows },
          ...(confirmed.current ? { confirm: confirmed.current } : {})
        })
      );
      setPhase('ready');
    } catch (err) {
      setPhase('error');
      setMessage(errorMessage(err));
    }
  }, [clusterId, pod, container, start]);
  const openShell = useEffectEvent(() => open());

  // The pod's containers, for the picker.
  const readPod = useEffectEvent(() => pod);
  const pickFirstContainer = useEffectEvent((names: string[]) => {
    if (!tab.kubeContainer && names[0]) setContainer(tab.id, names[0]);
  });
  const podNamespace = pod?.namespace;
  const podName = pod?.name;
  useEffect(() => {
    const target = readPod();
    if (!target || !clusterId) return;
    let current = true;
    kubeApi
      .object({ id: clusterId, ref: target, format: 'json' })
      .then(text => {
        if (!current) return;
        podJson.current = JSON.parse(text);
        const names = podContainers(podJson.current);
        setContainers(names);
        pickFirstContainer(names);
      })
      .catch(err => {
        if (!current) return;
        setPhase('error');
        setMessage(errorMessage(err));
      });
    return () => {
      current = false;
    };
  }, [clusterId, podNamespace, podName]);

  const pasteText = useCallback(async (raw: string) => {
    const term = termRef.current;
    if (!term || !raw) return;
    // Hidden control characters are never typed: an escape sequence in copied text can break out of bracketed paste.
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

  // One terminal per mounted tab.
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
    // Keys the terminal consumed must not reach the app's window-level shortcuts too.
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

    // A program in the shell can set the title many times a second: apply the latest a few times a second.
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
      searchRef.current = null;
      // The tab going away ends the session: a shell has no one to come back to.
      stopStream();
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      // A remount (StrictMode, or the tab coming back) starts a shell of its own.
      started.current = false;
      openedFor.current = undefined;
      setPhase('gate');
    };
  }, [tab.id, pasteText]);

  // Open the shell once there is a container and nothing stands in the way.
  // Another container is another shell.
  useEffect(() => {
    if (container && openedFor.current && container !== openedFor.current) void openShell();
  }, [container]);
  useEffect(() => {
    if (
      started.current ||
      !container ||
      !cluster ||
      refused ||
      (needsName && !named) ||
      phase !== 'gate'
    )
      return;
    started.current = true;
    void openShell();
  }, [container, cluster, refused, needsName, named, phase]);

  useEffect(() => {
    if (!isActive) return;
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
  }, [isActive, phase]);
  useActivationFocus(
    isActive,
    () => {
      const frame = requestAnimationFrame(() => termRef.current?.focus());
      return () => cancelAnimationFrame(frame);
    },
    phase
  );

  // The gate stays until it is answered, however the container list fared meanwhile.
  const gate = refused || (needsName && !named);
  /** What the terminal holds (its scrollback and screen) as text, trailing blank lines dropped. */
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
    const base = `${pod?.name ?? 'shell'}-${stamp}`.replace(/[^\w.-]+/g, '_');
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
      setPhase('error');
      setMessage(`Could not save the session: ${errorMessage(err)}`);
    }
  };

  const confirmNow = () => {
    confirmed.current = typed;
    setNamed(true);
    started.current = true;
    void open();
  };

  return (
    <div className="bg-bg-app relative flex h-full w-full flex-col">
      <div className="border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b px-2">
        <div className="w-44 shrink-0">
          <Select
            size="sm"
            aria-label="Container"
            value={container ?? ''}
            disabled={gate}
            onChange={e => setContainer(tab.id, e.target.value)}
            options={containers.map(name => ({ value: name, label: name }))}
          />
        </div>
        <span className="text-text-muted truncate text-xs">
          {pod?.namespace}/{pod?.name}
          {cluster ? ` · ${cluster.name}` : ''}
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
          {(phase === 'ended' || phase === 'error') && (
            <Button size="sm" onClick={() => void open()}>
              Reconnect
            </Button>
          )}
        </div>
      </div>

      {message && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {message}
        </div>
      )}

      {gate && (
        <div className="bg-bg-base absolute inset-x-0 top-(--header-height) bottom-0 z-10 flex items-start justify-center p-8">
          <div className="border-border-subtle bg-bg-elevated flex w-full max-w-md flex-col gap-3 rounded-md border p-4">
            {refused ? (
              <>
                <div className="text-text-primary text-sm font-semibold">
                  This cluster is read-only
                </div>
                <div className="text-text-muted text-xs">
                  A shell can change anything the pod can reach, so a read-only cluster does not
                  allow one. Turn read-only off in the cluster&apos;s connection settings to open a
                  shell.
                </div>
                <Button
                  size="sm"
                  className="self-start"
                  onClick={() => {
                    editSavedConnection(clusterId);
                  }}
                >
                  Edit cluster…
                </Button>
              </>
            ) : (
              <>
                <div className="text-text-primary text-sm font-semibold">
                  Open a shell on a production cluster
                </div>
                <div className="text-text-muted text-xs">
                  Type the cluster&apos;s name, <b>{cluster?.name}</b>, to open a shell in{' '}
                  {pod?.name}.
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
                  disabled={typed.trim() !== cluster?.name || !container}
                  onClick={confirmNow}
                >
                  Open shell
                </Button>
              </>
            )}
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
