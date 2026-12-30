import type { ExtensionTabRef } from '@host/renderer/tabKinds';
import { isLiveStatus, useSshStore } from './ssh.store';
import { useSettingsStore } from '@host/renderer/settings';
import { isSshTabKind, type SshTabKind } from './sshTabs';
import { log as rootLog } from '@host/renderer/log';

const log = rootLog.child('ssh-close-guard');

/** Tabs the user already agreed to disconnect, so the re-run close doesn't ask twice. */
const confirmed = new Set<string>();
/** Tabs a confirm is already showing for — a second close click must not stack another. */
const pending = new Set<string>();

/**
 * Ask before a close cuts off live SSH sessions or running file transfers.
 *
 * Returns true when the close must wait for an answer — the caller returns at
 * once, and `proceed` re-runs it if the user agrees. Returns false when there
 * is nothing to ask about (no live terminal among `closing`, the setting is
 * off, or the user already said yes), and the caller closes as usual.
 *
 * Every close path goes through the tabs store, so asking here covers the
 * sidebar, the tab menu, shortcuts and the bulk closes alike.
 */
export function guardSshClose(
  closingTabs: readonly ExtensionTabRef[],
  proceed: () => void
): boolean {
  const closing = closingTabs.filter((t): t is ExtensionTabRef<SshTabKind> => isSshTabKind(t.kind));
  if (closing.length === 0) return false;
  const ssh = useSshStore.getState();
  const liveShells =
    useSettingsStore.getState().terminalConfirmClose === 'off'
      ? []
      : closing.filter(
          t =>
            t.kind === 'ssh-terminal' &&
            t.payload.sessionId &&
            !confirmed.has(t.tabId) &&
            isLiveStatus(ssh.sessions[t.payload.sessionId]?.status)
        );
  // Transfers are always asked about: cancelling one loses work the setting never covered.
  const transferring = closing.filter(
    t => t.kind === 'ssh-sftp' && !confirmed.has(t.tabId) && (ssh.activeTransfers[t.tabId] ?? 0) > 0
  );
  const asking = [...liveShells, ...transferring];
  if (asking.length === 0) {
    for (const t of closing) confirmed.delete(t.tabId);
    return false;
  }
  if (asking.some(t => pending.has(t.tabId))) return true;
  for (const t of asking) pending.add(t.tabId);

  const names = [
    ...new Set(asking.map(t => ssh.hosts.find(h => h.id === t.payload.hostId)?.name ?? t.title))
  ];
  const [shell] = liveShells;
  // The other tabs of the host stay connected, so closing one of them is no disconnect.
  const isOneOfSeveral =
    asking.length === 1 &&
    shell !== undefined &&
    Object.entries(ssh.sessions).some(
      ([id, s]) =>
        id !== shell.payload.sessionId &&
        s.hostId === shell.payload.hostId &&
        isLiveStatus(s.status)
    );
  const transfers = transferring.reduce((n, t) => n + (ssh.activeTransfers[t.tabId] ?? 0), 0);
  const parts: string[] = [];
  if (liveShells.length === 1) {
    parts.push(
      isOneOfSeveral
        ? 'Anything still running in it may be stopped. The other tabs of this host stay connected.'
        : 'Closing ends its SSH session. Anything still running in it may be stopped.'
    );
  } else if (liveShells.length > 1) {
    parts.push(
      `Closing ends ${liveShells.length} SSH sessions (${names.join(', ')}). ` +
        'Anything still running in them may be stopped.'
    );
  }
  if (transfers > 0) {
    parts.push(
      `${transfers} file transfer${transfers === 1 ? '' : 's'} still under way will be cancelled.`
    );
  }
  // Which tabs to ask about is decided here and now; the dialog's module loads on first use, because this one is
  // reached from the extension's registration, which must load in plain Node (registry.test.ts).
  void import('@host/renderer/uiState')
    .then(({ hostDialogs }) =>
      hostDialogs.confirm({
        title:
          liveShells.length === 0
            ? `Close and stop ${transfers} transfer${transfers === 1 ? '' : 's'}?`
            : asking.length === 1
              ? isOneOfSeveral
                ? `Close this terminal of ${names[0]}?`
                : `Disconnect ${names[0]}?`
              : `Disconnect ${asking.length} sessions?`,
        message: parts.join(' '),
        confirmText:
          liveShells.length === 0 ? 'Close and stop' : isOneOfSeveral ? 'Close' : 'Disconnect',
        cancelText: 'Keep open',
        isDangerous: true,
        // The setting is about terminals only; it's offered when only terminals are asked about.
        checkbox:
          transferring.length === 0
            ? {
                label: "Don't ask again",
                onConfirm: checked => {
                  if (checked)
                    useSettingsStore.getState().setSetting('terminalConfirmClose', 'off');
                }
              }
            : undefined
      })
    )
    .then(
      ok => {
        if (!ok) return;
        for (const t of asking) confirmed.add(t.tabId);
        proceed();
      },
      err => log.error('Could not ask before closing SSH tabs', err)
    )
    // Whatever happened, the next close may ask again: a tab left pending could never be closed.
    .finally(() => {
      for (const t of asking) pending.delete(t.tabId);
    });
  return true;
}
