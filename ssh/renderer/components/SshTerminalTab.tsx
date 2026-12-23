import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { SearchAddon } from '@xterm/addon-search';
import {
  TerminalFindBar,
  pasteNeedsConfirm,
  pastePreview,
  pastedLines,
  sanitizePaste,
  terminalFontFamily,
  terminalTheme,
  sanitizeTerminalTitle,
  terminalKeyAction,
  terminalTabTitle,
  attachCursorClick
} from '@host/renderer/terminal';
import '@xterm/xterm/css/xterm.css';
import type { SshForwardState, SshPortMessage, SshPromptAnswer } from '@ext/ssh/shared/types';
import type { SshTab } from '../sshTabs';
import { renameTab } from '@host/renderer/tabs';
import { useActivationFocus } from '@host/renderer/launcherApps';
import { useSshStore } from '../ssh.store';
import { useSettingsStore, matchesShortcut } from '@host/renderer/settings';
import { sshApi } from '../ssh.api';
import { showSaveFileDialog } from '@host/renderer/files';
import { isMac } from '@host/renderer/platform';
import { Button, ContextMenu } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { openSshTab } from '../openSshTab';
import { isSessionEnded, useSshSession } from '../useSshSession';
import { SshPromptDialog } from './SshPromptDialog';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('ssh-terminal');

interface Props {
  tab: SshTab;
  isActive: boolean;
}

/** Clipboard access can be refused (window not focused, permission): never an unhandled rejection. */
function copySelection(term: Terminal): void {
  const text = term.getSelection();
  if (text) void bestEffort(navigator.clipboard.writeText(text), 'copy selection', log);
  term.clearSelection();
}

/** A host's own scrollback when it sets one, otherwise the Terminal setting. */
function scrollbackFor(hostLines: number | undefined): number {
  return hostLines ?? Number(useSettingsStore.getState().terminalScrollback);
}

function readClipboard(): Promise<string> {
  return navigator.clipboard.readText().catch(() => '');
}

/**
 * An SSH terminal: xterm.js in the tab, the shell in the host's ssh-worker.
 *
 * The tab is a view of a session, not its owner. Unmounting (the tab going
 * cold, the window reloading) lets go of the port but leaves the shell
 * running; mounting again reattaches and the worker replays the screen. Only
 * closing the tab ends the session (the tab kind's `onClosed`).
 */
export default function SshTerminalTab({ tab, isActive }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; hasSelection: boolean } | null>(null);
  /** The search addon of the open find bar; `null` while the bar is closed. */
  const [findSearch, setFindSearch] = useState<SearchAddon | null>(null);
  const [bell, setBell] = useState(false);
  const [logPath, setLogPath] = useState<string | null>(null);
  const [forwards, setForwards] = useState<SshForwardState[]>([]);
  const searchRef = useRef<SearchAddon | null>(null);

  const host = useSshStore(s => s.hosts.find(h => h.id === tab.sshHostId));
  const hostName = host?.name ?? tab.title;
  const environment = host?.environment;
  const scrollback = host?.terminal?.scrollback;

  // The title the tab opened with ("Terminal 2"), for when the shell clears its own.
  const baseTitleRef = useRef(tab.title.split(' · ')[0]);

  // ── Session wiring (shared by every SSH tab kind) ─────────────
  const session = useSshSession({
    tab,
    kind: 'terminal',
    openWith: () => ({
      cols: termRef.current?.cols ?? 80,
      rows: termRef.current?.rows ?? 24,
      cwd: tab.sshCwd
    }),
    onBound: port => {
      const term = termRef.current;
      if (!term) return;
      // The window may have been resized while detached (or the renderer
      // reloaded at another size): the pty must match this terminal.
      port.postMessage({ t: 'resize', cols: term.cols, rows: term.rows });
      // …and the worker's screen keeps as much as this terminal does.
      port.postMessage({ t: 'scrollback', lines: term.options.scrollback ?? 5000 });
    },
    onMessage: (msg, port) => {
      const term = termRef.current;
      if (!term) return;
      switch (msg.t) {
        case 'data': {
          const bytes = msg.data.byteLength;
          term.write(msg.data, () => port.postMessage({ t: 'ack', bytes }));
          return;
        }
        case 'replay': {
          const chars = msg.data.length;
          term.reset();
          term.write(msg.data, () => port.postMessage({ t: 'ack', bytes: chars }));
          return;
        }
        case 'forwards':
          setForwards(msg.forwards);
          return;
        case 'log-state':
          setLogPath(msg.path);
          if (msg.error) {
            term.write(`\r\n\x1b[2m[Session log stopped: ${msg.error}]\x1b[0m\r\n`);
          }
          return;
        default:
          return;
      }
    },
    onEnded: (ended, by) => {
      setLogPath(null);
      setForwards([]);
      const term = termRef.current;
      if (!term) return;
      if (by === 'reattach') {
        term.write('\x1b[2m[Disconnected. Press Enter to reconnect.]\x1b[0m\r\n');
        return;
      }
      if (by === 'start' && ended.state === 'error') {
        term.write(`\r\n\x1b[2m[${ended.message} Press Enter to try again.]\x1b[0m\r\n`);
        return;
      }
      const line =
        ended.state === 'error'
          ? ended.message
          : (ended.reason ??
            (ended.exitCode !== undefined
              ? `Session ended (exit ${ended.exitCode}).`
              : 'Session ended.'));
      term.write(`\r\n\x1b[2m[${line} Press Enter to reconnect.]\x1b[0m\r\n`);
    }
  });
  const { status, statusRef, prompts, post, connect, start } = session;

  /**
   * Every paste lands here — keyboard, menu, right-click and the browser's own
   * paste event — so the multi-line guard can't be walked around.
   */
  const pasteText = useCallback(
    async (raw: string) => {
      const term = termRef.current;
      if (!term || !raw || statusRef.current.state !== 'ready') return;
      // Hidden control characters are never typed, whatever the guard setting:
      // an escape sequence in copied text can break out of bracketed paste.
      const { text, removed } = sanitizePaste(raw);
      // Nothing but control characters: nothing to paste, nothing to ask.
      if (!text) return;
      if (removed > 0) {
        const ok = await hostDialogs.confirm({
          title: 'The clipboard holds hidden control characters',
          message:
            `${removed} invisible control character${removed === 1 ? '' : 's'} (such as escape ` +
            'sequences) would have been typed along with the text. Copied text that hides them ' +
            'is a known way to run commands you did not see. They will be removed; paste what is left?' +
            `\n\n${pastePreview(text)}`,
          confirmText: 'Paste without them',
          isDangerous: true
        });
        if (!ok) return;
      }
      const guard = useSettingsStore.getState().terminalPasteGuard;
      if (pasteNeedsConfirm(text, guard, environment)) {
        const lines = pastedLines(text).length;
        const ok = await hostDialogs.confirm({
          title:
            lines === 1
              ? `Paste and run this line on ${hostName}?`
              : `Paste ${lines} lines into ${hostName}?`,
          message: `${lines === 1 ? 'It ends in a line break, so it runs as soon as it is pasted' : 'Each line may run as a command'}:\n\n${pastePreview(text)}`,
          confirmText: 'Paste',
          isDangerous: environment === 'production'
        });
        if (!ok) return;
      }
      termRef.current?.paste(text);
      termRef.current?.focus();
    },
    [environment, hostName, statusRef]
  );

  const pasteFromClipboard = useCallback(async () => {
    await pasteText(await readClipboard());
  }, [pasteText]);

  // The terminal is built once per mounted tab and outlives renders: it reads what changes through these.
  const postToSession = useEffectEvent((message: SshPortMessage) => post(message));
  const reconnect = useEffectEvent(() => connect());
  const startSession = useEffectEvent(() => start());
  const pasteClipboard = useEffectEvent(() => pasteFromClipboard());
  const pasteTyped = useEffectEvent((text: string) => pasteText(text));
  const currentScrollback = useEffectEvent(() => scrollbackFor(scrollback));

  // ── Terminal lifetime (one per mounted tab) ───────────────────
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const prefs = useSettingsStore.getState();
    const term = new Terminal({
      fontFamily: terminalFontFamily(container),
      fontSize: Number(prefs.terminalFontSize),
      cursorStyle: prefs.terminalCursorStyle,
      cursorBlink: prefs.terminalCursorBlink === 'on',
      scrollback: currentScrollback(),
      allowProposedApi: true,
      theme: terminalTheme(container),
      macOptionIsMeta: false,
      altClickMovesCursor: prefs.terminalClickToMoveCursor !== 'off',
      rightClickSelectsWord: false
    });
    termRef.current = term;
    const fit = new FitAddon();
    fitRef.current = fit;
    term.loadAddon(fit);
    const search = new SearchAddon();
    searchRef.current = search;
    term.loadAddon(search);
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = '11';
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        // Remote output decides what looks like a link: open only on a
        // deliberate Ctrl/Cmd+click, and main allows http(s) only.
        if (!(event.ctrlKey || event.metaKey)) return;
        sshApi.openLink(uri).catch(err => log.warn('Link refused', err));
      })
    );
    term.open(container);

    // WebGL for speed; the DOM renderer when it isn't available (and in e2e,
    // where the buffer is read back through the DOM).
    if (!navigator.webdriver) {
      try {
        const webgl = new WebglAddon();
        webgl.onContextLoss(() => webgl.dispose());
        term.loadAddon(webgl);
      } catch {
        // No WebGL: the DOM renderer is already in place.
      }
    }

    // ── Keyboard: the shell gets its keys; the clipboard and the launcher are ours.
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
      if (action === 'copy') copySelection(term);
      else if (action === 'find') setFindSearch(search);
      else void pasteClipboard();
      return false;
    });
    // Keys the terminal consumed must not also reach the app's window-level
    // shortcuts (Ctrl+S save, F5 run query, …); only the launcher's own keys,
    // which xterm was told to ignore above, carry on.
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
    container.addEventListener('keydown', stopAtTerminal);

    // The browser's own paste (the macOS Edit menu, middle-click on Linux)
    // goes straight to xterm's textarea; take it first so it is guarded too.
    const onPaste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      void pasteTyped(event.clipboardData?.getData('text/plain') ?? '');
    };
    container.addEventListener('paste', onPaste, true);

    // Copy-on-select follows the mouse, not every selection change: search
    // selects its matches too, and must not overwrite the clipboard with them.
    const onMouseUp = () => {
      if (useSettingsStore.getState().terminalCopyOnSelect !== 'on') return;
      const text = term.getSelection();
      if (text) void bestEffort(navigator.clipboard.writeText(text), 'copy selection', log);
    };
    container.addEventListener('mouseup', onMouseUp);

    let bellTimer: ReturnType<typeof setTimeout> | null = null;
    const bellListener = term.onBell(() => {
      if (useSettingsStore.getState().terminalBell !== 'visual') return;
      setBell(true);
      if (bellTimer) clearTimeout(bellTimer);
      bellTimer = setTimeout(() => setBell(false), 150);
    });

    const input = term.onData(data => {
      const s = statusRef.current;
      if (isSessionEnded(s)) {
        if (data === '\r') void reconnect();
        return;
      }
      if (s.state === 'ready') postToSession({ t: 'input', data });
    });
    const binaryInput = term.onBinary(data => {
      if (statusRef.current.state === 'ready') postToSession({ t: 'input', data, binary: true });
    });
    const disposeCursorClick = attachCursorClick(
      term,
      container,
      () => ({
        mode: useSettingsStore.getState().terminalClickToMoveCursor,
        canSend: statusRef.current.state === 'ready'
      }),
      data => postToSession({ t: 'input', data })
    );
    const resize = term.onResize(({ cols, rows }) => postToSession({ t: 'resize', cols, rows }));
    // A remote program can set the title many times a second (a spinner, a
    // progress counter): apply the latest at most a few times a second.
    let pendingTitle: string | null = null;
    let titleTimer: ReturnType<typeof setTimeout> | null = null;
    const title = term.onTitleChange(raw => {
      pendingTitle = raw;
      if (titleTimer) return;
      titleTimer = setTimeout(() => {
        titleTimer = null;
        const clean = sanitizeTerminalTitle(pendingTitle ?? '');
        renameTab(tab.id, terminalTabTitle(baseTitleRef.current, clean));
      }, 250);
    });

    let disposed = false;
    let frame = 0;
    const refit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        // An offscreen (inactive) tab still has a real size; a zero-size one is
        // mid-layout and would shrink the remote terminal to one column.
        if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit();
      });
    };
    const observer = new ResizeObserver(refit);
    observer.observe(container);
    if (container.clientWidth > 0 && container.clientHeight > 0) fit.fit();

    void document.fonts?.ready.then(() => {
      if (disposed) return;
      term.clearTextureAtlas();
      refit();
    });

    // Settings apply to open terminals at once, not just new ones.
    const unsubscribeSettings = useSettingsStore.subscribe((next, prev) => {
      if (next.terminalFontSize !== prev.terminalFontSize) {
        term.options.fontSize = Number(next.terminalFontSize);
        refit();
      }
      if (next.terminalCursorStyle !== prev.terminalCursorStyle) {
        term.options.cursorStyle = next.terminalCursorStyle;
      }
      if (next.terminalCursorBlink !== prev.terminalCursorBlink) {
        term.options.cursorBlink = next.terminalCursorBlink === 'on';
      }
      if (next.terminalClickToMoveCursor !== prev.terminalClickToMoveCursor) {
        term.options.altClickMovesCursor = next.terminalClickToMoveCursor !== 'off';
      }
      if (next.terminalScrollback !== prev.terminalScrollback) {
        const lines = currentScrollback();
        term.options.scrollback = lines;
        postToSession({ t: 'scrollback', lines });
      }
    });

    // Keep the colours in step with the app theme and accent.
    const themeObserver = new MutationObserver(() => {
      term.options.theme = terminalTheme(container);
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style', 'class']
    });

    // Reattach to a live session, or start one.
    void startSession();

    return () => {
      disposed = true;
      if (titleTimer) clearTimeout(titleTimer);
      if (bellTimer) clearTimeout(bellTimer);
      cancelAnimationFrame(frame);
      observer.disconnect();
      themeObserver.disconnect();
      unsubscribeSettings();
      disposeCursorClick();
      container.removeEventListener('keydown', stopAtTerminal);
      container.removeEventListener('paste', onPaste, true);
      container.removeEventListener('mouseup', onMouseUp);
      bellListener.dispose();
      input.dispose();
      binaryInput.dispose();
      resize.dispose();
      title.dispose();
      // The session hook lets go of the port; the shell keeps running.
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      searchRef.current = null;
      setFindSearch(null);
    };
    // `statusRef` is the session hook's own ref and never changes.
  }, [tab.id, statusRef]);

  // Apply per-host scrollback edits to an already-open terminal.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    const lines = scrollbackFor(scrollback);
    if (term.options.scrollback === lines) return;
    term.options.scrollback = lines;
    post({ t: 'scrollback', lines });
  }, [scrollback, post]);

  // Refit when the tab comes to the front.
  useEffect(() => {
    if (!isActive) return;
    const term = termRef.current;
    if (!term) return;
    const frame = requestAnimationFrame(() => {
      const el = containerRef.current;
      if (el && el.clientWidth > 0 && el.clientHeight > 0) fitRef.current?.fit();
    });
    const hook = {
      text: () => {
        const buffer = term.buffer.active;
        const lines: string[] = [];
        for (let i = 0; i < buffer.length; i++) {
          lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
        }
        return lines.join('\n');
      },
      status: () => statusRef.current.state
    };
    window.e2eTerminal = hook;
    return () => {
      cancelAnimationFrame(frame);
      // Don't keep a closed terminal (and its whole scrollback) reachable.
      if (window.e2eTerminal === hook) delete window.e2eTerminal;
    };
  }, [isActive, statusRef]);
  useActivationFocus(isActive, () => {
    const frame = requestAnimationFrame(() => termRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  });

  /** End this tab's session and start a fresh one on the same host. */
  const restart = () => {
    setLogPath(null);
    setForwards([]);
    termRef.current?.reset();
    session.restart();
  };

  const startLogging = async () => {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const path = await bestEffort(
      showSaveFileDialog({
        defaultPath: `${hostName.replace(/[^\w.-]+/g, '_')}-${stamp}.log`,
        filters: [{ name: 'Session logs', extensions: ['log', 'txt'] }]
      }),
      'show the save dialog',
      log
    );
    if (path) post({ t: 'log', path });
  };

  const answer = (promptId: string, reply: SshPromptAnswer) => {
    session.answer(promptId, reply);
    termRef.current?.focus();
  };

  const banner =
    status.state === 'starting' || status.state === 'connecting'
      ? `Connecting to ${hostName}…`
      : status.state === 'authenticating'
        ? `Logging in to ${hostName}…`
        : null;

  return (
    <div className="bg-bg-app relative flex h-full w-full flex-col">
      {banner && (
        <div className="text-text-muted border-border-subtle border-b px-3 py-1 text-xs">
          {banner}
        </div>
      )}
      {forwards.length > 0 && status.state === 'ready' && (
        <div className="border-border-subtle flex flex-col border-b px-3 py-0.5 text-xs">
          {forwards.map(f => (
            <span
              key={f.id}
              className={f.state === 'error' ? 'text-error' : 'text-text-muted'}
              title={f.error}
            >
              {f.state === 'error'
                ? f.type === 'remote'
                  ? `Remote forward :${f.actualRemotePort ?? f.remotePort} not running — ${f.error}`
                  : `Forward 127.0.0.1:${f.localPort} not running — ${f.error}`
                : f.type === 'remote'
                  ? `Forwarding remote :${f.actualRemotePort ?? f.remotePort} → ${f.targetHost}:${f.targetPort}`
                  : f.type === 'dynamic'
                    ? `SOCKS5 proxy on 127.0.0.1:${f.localPort}`
                    : `Forwarding 127.0.0.1:${f.localPort} → ${f.remoteHost}:${f.remotePort}`}
            </span>
          ))}
        </div>
      )}
      {logPath && (
        <div
          className="text-text-muted border-border-subtle flex items-center gap-2 border-b px-3 py-0.5 text-xs"
          title={logPath}
        >
          <span className="bg-error h-1.5 w-1.5 shrink-0 rounded-full" />
          <span className="min-w-0 flex-1 truncate">Logging to {logPath}</span>
          <Button size="sm" variant="ghost" onClick={() => post({ t: 'log', path: null })}>
            Stop
          </Button>
        </div>
      )}
      {isSessionEnded(status) && (
        <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1 text-xs">
          <span className={status.state === 'error' ? 'text-error' : 'text-text-muted'}>
            {status.state === 'error' ? status.message : 'Disconnected.'}
          </span>
          <span className="flex-1" />
          <Button size="sm" variant="primary" onClick={() => void connect()}>
            Reconnect
          </Button>
        </div>
      )}
      <div
        className="min-h-0 flex-1 overflow-hidden px-2 pt-1"
        // The padding shares the terminal's own background, so the pane reads as
        // one surface instead of xterm's canvas framed by the app background.
        style={{
          background: 'var(--color-term-bg)',
          // The visual bell: a brief inset flash.
          boxShadow: bell ? 'inset 0 0 0 2px var(--color-warning)' : undefined
        }}
        data-testid="ssh-terminal"
        onContextMenu={e => {
          e.preventDefault();
          // PuTTY-style right-click paste when chosen; Shift+right-click still
          // opens the menu, so it is never out of reach.
          if (useSettingsStore.getState().terminalRightClick === 'paste' && !e.shiftKey) {
            void pasteFromClipboard();
            return;
          }
          setMenu({
            x: e.clientX,
            y: e.clientY,
            hasSelection: Boolean(termRef.current?.hasSelection())
          });
        }}
      >
        <div ref={containerRef} className="h-full w-full" />
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: 'Copy',
              disabled: !menu.hasSelection,
              onClick: () => {
                if (termRef.current) {
                  copySelection(termRef.current);
                  termRef.current.focus();
                }
              }
            },
            {
              label: 'Paste',
              disabled: status.state !== 'ready',
              onClick: () => void pasteFromClipboard()
            },
            { label: 'Select all', onClick: () => termRef.current?.selectAll() },
            { label: 'Find…', onClick: () => setFindSearch(searchRef.current) },
            {
              label: 'Clear scrollback',
              onClick: () => {
                termRef.current?.clear();
                termRef.current?.focus();
              }
            },
            { divider: true },
            logPath
              ? { label: 'Stop logging', onClick: () => post({ t: 'log', path: null }) }
              : { label: 'Log session to file…', onClick: () => void startLogging() },
            { divider: true },
            {
              label: 'New terminal on this host',
              onClick: () => tab.sshHostId && openSshTab(tab.sshHostId)
            },
            { label: 'Restart session', onClick: restart }
          ]}
        />
      )}
      {findSearch && (
        <TerminalFindBar
          search={findSearch}
          onClose={() => {
            setFindSearch(null);
            searchRef.current?.clearDecorations();
            termRef.current?.clearSelection();
            termRef.current?.focus();
          }}
        />
      )}
      {prompts[0] && (
        <SshPromptDialog
          key={prompts[0].promptId}
          prompt={prompts[0].prompt}
          onAnswer={reply => answer(prompts[0].promptId, reply)}
        />
      )}
    </div>
  );
}
