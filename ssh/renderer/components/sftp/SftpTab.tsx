import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { Columns2, Download, PanelTop, Rows2, Upload } from 'lucide-react';
import type { SftpConflict, SftpTransfer, SftpTransferCounts } from '@ext/ssh/shared/types';
import { updateTabPayload } from '@host/renderer/tabs';
import type { SftpTabState, SshTab } from '@ext/ssh/renderer/sshTabs';
import { useSshStore } from '@ext/ssh/renderer/ssh.store';
import { hostDialogs } from '@host/renderer/uiState';
import { Button, SegmentedControl, type MenuItem } from '@host/renderer/ui';
import { TerminalIcon } from '@host/renderer/icons';
import { localFiles as localfsApi } from '@host/renderer/localFiles';
import { openSshTab } from '@ext/ssh/renderer/openSshTab';
import { isSessionEnded, useSshSession } from '@ext/ssh/renderer/useSshSession';
import { SshPromptDialog } from '../SshPromptDialog';
import { FilePane, type Received } from './FilePane';
import { localSource, remoteSource } from './fileSource';
import { useSftpRequests } from './useSftpRequests';
import { TransferTray } from './TransferTray';
import { ConflictDialog } from './ConflictDialog';
import { bestEffort } from '@shared/utils/async';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('sftp');

interface Props {
  tab: SshTab;
  isActive: boolean;
}

/**
 * A host's files over SFTP: browse and manage
 * them, and copy files between the server and this machine. Transfers run in
 * the host's ssh-worker and carry on while the tab is in the background.
 */
export default function SftpTab({ tab }: Props) {
  const host = useSshStore(s => s.hosts.find(h => h.id === tab.sshHostId));
  /** A remote file being fetched for "Open" — asking again meanwhile does nothing. */
  const opening = useRef<string | null>(null);
  const state: SftpTabState = tab.sftpState ?? {};
  const [transfers, setTransfers] = useState<SftpTransfer[]>([]);
  const [counts, setCounts] = useState<SftpTransferCounts | null>(null);
  const [conflicts, setConflicts] = useState<Array<{ id: string; conflict: SftpConflict }>>([]);
  const [bound, setBound] = useState(false);
  const [remoteRefresh, setRemoteRefresh] = useState(0);
  const [localRefresh, setLocalRefresh] = useState(0);
  const onMessageRef = useRef<(m: Parameters<typeof requests.onMessage>[0]) => boolean>(
    () => false
  );

  const patch = useCallback(
    (p: Partial<SftpTabState>) =>
      updateTabPayload(tab.id, 'ssh-sftp', payload => ({
        ...payload,
        sftp: { ...payload.sftp, ...p }
      })),
    [tab.id]
  );

  const session = useSshSession({
    tab,
    kind: 'sftp',
    onBound: () => setBound(true),
    onEnded: () => {
      setBound(false);
      // The worker's last word may not have reached this tab before the
      // connection went: anything still moving did not finish.
      setTransfers(list =>
        list.map(t =>
          t.state === 'queued' || t.state === 'running'
            ? { ...t, state: 'failed', rate: 0, error: 'Disconnected', noRetry: true }
            : t
        )
      );
      setCounts(c =>
        c ? { ...c, failed: c.failed + c.queued + c.running, queued: 0, running: 0 } : c
      );
    },
    onMessage: msg => {
      if (onMessageRef.current(msg)) return;
      switch (msg.t) {
        case 'sftp-transfers':
          setTransfers(msg.transfers);
          setCounts(msg.counts);
          return;
        case 'sftp-conflict':
          setConflicts(c => [...c, { id: msg.conflictId, conflict: msg.conflict }]);
          return;
        default:
          return;
      }
    }
  });
  const { status, prompts, post, start, restart } = session;
  const ready = bound && status.state === 'ready';
  const requests = useSftpRequests(post, ready);
  const request = requests.request;
  // The session is made before the requests that answer it, so its messages reach them through this ref.
  useLayoutEffect(() => {
    onMessageRef.current = requests.onMessage;
  }, [requests.onMessage]);

  const startSession = useEffectEvent(() => start());
  useEffect(() => {
    void startSession();
  }, [tab.id]);

  const remote = useMemo(() => remoteSource(request), [request]);
  const local = useMemo(() => localSource(localfsApi), []);
  const layout = state.layout ?? 'side';
  const split = state.split ?? 0.5;
  const showLocal = layout !== 'remote';

  // This machine's pane starts in the home folder.
  useEffect(() => {
    if (state.localPath) return;
    localfsApi.home().then(
      home => patch({ localPath: home }),
      () => {}
    );
  }, [state.localPath, patch]);

  // First time in: start at the login's home folder.
  useEffect(() => {
    if (!ready || state.remotePath) return;
    request({ op: 'home' }).then(
      home => patch({ remotePath: home }),
      () => {}
    );
  }, [ready, state.remotePath, request, patch]);

  // What closing the tab would cancel — the close guard asks about it.
  const active = counts ? counts.queued + counts.running : 0;
  useEffect(() => {
    useSshStore.getState().setActiveTransfers(tab.id, active);
  }, [active, tab.id]);
  useEffect(() => () => useSshStore.getState().setActiveTransfers(tab.id, 0), [tab.id]);

  // A finished transfer changes the folder it landed in: show it — once a
  // second at most, so a batch of thousands isn't a listing per file.
  const seenDone = useRef(new Set<string>());
  const refreshTimers = useRef<{ up?: number; down?: number }>({});
  useEffect(() => {
    const fresh = { up: false, down: false };
    for (const t of transfers) {
      if (t.state !== 'done' || seenDone.current.has(t.id)) continue;
      seenDone.current.add(t.id);
      fresh[t.direction === 'upload' ? 'up' : 'down'] = true;
    }
    const later = (side: 'up' | 'down', bump: () => void) => {
      if (refreshTimers.current[side] !== undefined) return;
      refreshTimers.current[side] = window.setTimeout(() => {
        refreshTimers.current[side] = undefined;
        bump();
      }, 800);
    };
    if (fresh.up) later('up', () => setRemoteRefresh(n => n + 1));
    if (fresh.down) later('down', () => setLocalRefresh(n => n + 1));
  }, [transfers]);
  useEffect(
    () => () => {
      window.clearTimeout(refreshTimers.current.up);
      window.clearTimeout(refreshTimers.current.down);
    },
    []
  );

  const fail = (what: string) => (err: Error) =>
    void hostDialogs.alert({ title: `Could not ${what}`, message: err.message });

  // ── Between the two sides ────────────────────────────────────
  /** Download into `into`, or — with this machine's pane hidden — a folder the user picks. */
  const download = async (paths: string[], into?: string) => {
    const localDir =
      into ??
      (showLocal && state.localPath
        ? state.localPath
        : await localfsApi.pickFolder('Download to', state.localPath));
    if (!localDir) return;
    request({ op: 'download', paths, localDir }).catch(fail('download'));
  };

  const upload = (paths: string[], remoteDir: string) =>
    request({ op: 'upload', paths, remoteDir }).catch(fail('upload'));

  const uploadPicked = async (remoteDir: string) => {
    const paths = await localfsApi.pickFiles('Upload to the server');
    if (paths.length) void upload(paths, remoteDir);
  };

  const uploadFolderPicked = async (remoteDir: string) => {
    const folder = await localfsApi.pickFolder('Upload a folder to the server', state.localPath);
    if (folder) void upload([folder], remoteDir);
  };

  const receiveOnRemote = (received: Received, dir: string) => {
    if (received.from !== 'remote') void upload(received.paths, dir);
  };

  const receiveOnLocal = (received: Received, dir: string) => {
    if (received.from === 'remote') void download(received.paths, dir);
  };

  /** Open a file on this machine — the same rule as a server's: nothing that could run. */
  const openLocal = async (path: string) => {
    try {
      const result = await localfsApi.open(path);
      if (result.opened) return;
      const show = await hostDialogs.confirm({
        title: 'Not opened',
        message: `${result.reason}`,
        confirmText: 'Show in folder'
      });
      if (show) await localfsApi.reveal(path);
    } catch (err) {
      fail('open the file')(err as Error);
    }
  };

  const localEntryItems = (paths: string[]): MenuItem[] => [
    {
      label: 'Upload to the server',
      onClick: () => state.remotePath && void upload(paths, state.remotePath)
    },
    { label: 'Show in folder', onClick: () => void localfsApi.reveal(paths[0]) },
    { divider: true }
  ];

  /**
   * The divider between the panes: dragged (the pointer is captured, so no
   * window listeners outlive a drag), or moved with the arrow keys.
   */
  const panesRef = useRef<HTMLDivElement>(null);
  const setSplit = (at: number) => patch({ split: Math.min(0.8, Math.max(0.2, at)) });
  const dividerMove = (e: React.PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const box = panesRef.current?.getBoundingClientRect();
    if (!box) return;
    setSplit(
      layout === 'stack' ? (e.clientY - box.top) / box.height : (e.clientX - box.left) / box.width
    );
  };
  const dividerKey = (e: React.KeyboardEvent) => {
    const back = layout === 'stack' ? 'ArrowUp' : 'ArrowLeft';
    const forward = layout === 'stack' ? 'ArrowDown' : 'ArrowRight';
    if (e.key !== back && e.key !== forward) return;
    e.preventDefault();
    setSplit(split + (e.key === forward ? 0.05 : -0.05));
  };

  /**
   * Open a remote file: a private copy is downloaded first. Anything that
   * could run is never opened — main refuses it, and says why.
   */
  const openRemote = async (path: string) => {
    if (opening.current) return;
    opening.current = path;
    try {
      const local = await request({ op: 'openTemp', path });
      const result = await localfsApi.open(local);
      if (result.opened) return;
      const show = await hostDialogs.confirm({
        title: 'Not opened',
        message: `${result.reason} It was downloaded to a private temporary folder; use Download to keep a copy.`,
        confirmText: 'Show in folder'
      });
      if (show) await localfsApi.reveal(local);
    } catch (err) {
      fail('open the file')(err as Error);
    } finally {
      opening.current = null;
    }
  };

  const terminalHere = (dir: string) => {
    if (tab.sshHostId) openSshTab(tab.sshHostId, 'terminal', dir);
  };

  const remoteEntryItems = (
    paths: string[],
    entries: { kind: string; linkTo?: unknown }[]
  ): MenuItem[] => {
    const folder =
      entries.length === 1 && (entries[0].kind === 'dir' || entries[0].linkTo === 'dir');
    return [
      {
        label: showLocal ? 'Download to this computer' : 'Download…',
        onClick: () => void download(paths)
      },
      ...(folder
        ? [
            {
              label: 'Open terminal here',
              icon: <TerminalIcon />,
              onClick: () => terminalHere(paths[0])
            }
          ]
        : []),
      { divider: true }
    ];
  };

  const remoteFolderItems = (dir: string): MenuItem[] => [
    { label: 'Upload files…', onClick: () => void uploadPicked(dir) },
    { label: 'Upload a folder…', onClick: () => void uploadFolderPicked(dir) },
    { label: 'Open terminal here', icon: <TerminalIcon />, onClick: () => terminalHere(dir) },
    { divider: true }
  ];

  const hostName = host?.name ?? 'Server';
  const ended = isSessionEnded(status);

  return (
    <div className="bg-bg-app flex h-full w-full flex-col" data-testid="ssh-sftp">
      {(status.state === 'starting' || status.state === 'connecting') && (
        <Banner>Connecting to {hostName}…</Banner>
      )}
      {status.state === 'authenticating' && <Banner>Logging in to {hostName}…</Banner>}
      {ended && (
        <Banner tone="error">
          <span className="flex-1">
            {status.state === 'error' ? status.message : (status.reason ?? 'Disconnected.')}
          </span>
          <Button size="sm" variant="primary" onClick={restart}>
            Reconnect
          </Button>
        </Banner>
      )}

      <div className="border-border-subtle flex items-center gap-2 border-b px-3 py-1">
        <span className="text-text-muted flex-1 truncate text-[11px]">
          {showLocal
            ? 'Drag files between the panes to copy them'
            : 'Drop files from your file manager to upload them'}
        </span>
        <SegmentedControl
          size="sm"
          ariaLabel="Layout"
          value={layout}
          onChange={next => patch({ layout: next })}
          options={[
            { value: 'side', label: <Columns2 size={13} />, title: 'Side by side' },
            { value: 'stack', label: <Rows2 size={13} />, title: 'Server above this computer' },
            { value: 'remote', label: <PanelTop size={13} />, title: 'Server only' }
          ]}
        />
      </div>

      <div
        ref={panesRef}
        className={`flex min-h-0 flex-1 ${layout === 'stack' ? 'flex-col' : 'flex-row'}`}
      >
        <div className="min-h-0 min-w-0" style={{ flex: showLocal ? `${split} 1 0%` : '1 1 0%' }}>
          <FilePane
            tabId={tab.id}
            source={remote}
            title={hostName}
            path={ready ? (state.remotePath ?? null) : null}
            onNavigate={remotePath => patch({ remotePath })}
            showHidden={!!state.showHidden}
            onToggleHidden={() => patch({ showHidden: !state.showHidden })}
            onOpenFile={path => void openRemote(path)}
            onReceive={receiveOnRemote}
            entryItems={remoteEntryItems}
            folderItems={remoteFolderItems}
            refreshToken={remoteRefresh}
            acceptsOsFiles
            toolbar={selected => (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  title="Upload files here"
                  aria-label="Upload files"
                  onClick={() => state.remotePath && void uploadPicked(state.remotePath)}
                >
                  <Upload size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  title={
                    showLocal
                      ? 'Download the selection to this computer'
                      : 'Download the selection…'
                  }
                  aria-label="Download selection"
                  disabled={selected.length === 0}
                  onClick={() => void download(selected)}
                >
                  <Download size={14} />
                </Button>
              </>
            )}
          />
        </div>
        {showLocal && (
          <>
            <div
              role="separator"
              aria-orientation={layout === 'stack' ? 'horizontal' : 'vertical'}
              aria-label="Resize panes"
              className={`bg-border hover:bg-accent shrink-0 ${
                layout === 'stack' ? 'h-1.5 cursor-row-resize' : 'w-1.5 cursor-col-resize'
              }`}
              tabIndex={0}
              aria-valuenow={Math.round(split * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              onPointerDown={e => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={dividerMove}
              onKeyDown={dividerKey}
            />
            <div className="min-h-0 min-w-0" style={{ flex: `${1 - split} 1 0%` }}>
              <FilePane
                tabId={tab.id}
                source={local}
                title="This computer"
                path={state.localPath ?? null}
                onNavigate={localPath => patch({ localPath })}
                showHidden={!!state.showHiddenLocal}
                onToggleHidden={() => patch({ showHiddenLocal: !state.showHiddenLocal })}
                onOpenFile={path => void openLocal(path)}
                onReceive={receiveOnLocal}
                entryItems={localEntryItems}
                refreshToken={localRefresh}
                acceptsOsFiles={false}
                toolbar={selected => (
                  <Button
                    size="sm"
                    variant="ghost"
                    title="Upload the selection to the server"
                    aria-label="Upload selection"
                    disabled={selected.length === 0 || !state.remotePath}
                    onClick={() => state.remotePath && void upload(selected, state.remotePath)}
                  >
                    <Upload size={14} />
                  </Button>
                )}
              />
            </div>
          </>
        )}
      </div>

      <TransferTray
        transfers={transfers}
        counts={counts}
        onCancelAll={() => bestEffort(request({ op: 'cancelAll' }), 'cancel all transfers', log)}
        onCancel={transferId =>
          bestEffort(request({ op: 'cancel', transferId }), 'cancel a transfer', log)
        }
        onRetry={transferId =>
          bestEffort(request({ op: 'retry', transferId }), 'retry a transfer', log)
        }
        onClearFinished={() =>
          bestEffort(request({ op: 'clearFinished' }), 'clear finished transfers', log)
        }
      />

      {conflicts[0] && (
        <ConflictDialog
          key={conflicts[0].id}
          conflict={conflicts[0].conflict}
          onAnswer={(decision, applyToAll) => {
            post({ t: 'sftp-conflict-answer', conflictId: conflicts[0].id, decision, applyToAll });
            setConflicts(c => c.slice(1));
          }}
        />
      )}
      {prompts[0] && (
        <SshPromptDialog
          key={prompts[0].promptId}
          prompt={prompts[0].prompt}
          onAnswer={reply => session.answer(prompts[0].promptId, reply)}
        />
      )}
    </div>
  );
}

function Banner({
  children,
  tone = 'muted'
}: {
  children: React.ReactNode;
  tone?: 'muted' | 'error';
}) {
  return (
    <div
      className={`border-border-subtle flex items-center gap-3 border-b px-3 py-1.5 text-xs ${
        tone === 'error' ? 'text-error' : 'text-text-muted'
      }`}
    >
      {children}
    </div>
  );
}
