// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * SSH terminal tabs inside the tabs store: where they are listed, that closing
 * one ends its shell, and that a close which would cut off a live session asks
 * first (unless the user turned that off).
 */

const ok = <T>(data: T) => Promise.resolve({ success: true, data });
const closeSession = vi.fn((_sessionId: string) => ok(undefined));
// SSH channels go through the generic extension bridge; only `ssh:close-session` matters here.
const extInvoke = (channel: string, req?: { sessionId?: string }) =>
  channel === 'ssh:close-session' ? closeSession(req?.sessionId ?? '') : ok(undefined);

(globalThis as unknown as { window: Record<string, unknown> }).window = {
  ...globalThis.window,
  electron: {
    sync: {
      clearTempOutput: () => ok(undefined),
      loadTabs: () => ok(null),
      saveTabs: () => ok(undefined),
      loadTempOutput: () => ok(null),
      saveTempOutput: () => ok(undefined)
    },
    ext: { invoke: extInvoke, on: () => () => {} }
  }
};

const { useTabsStore } = await import('@renderer/store/tabs.store');
const { useSshStore } = await import('./ssh.store');
const { useDialogStore } = await import('@renderer/store/dialog.store');
const { useSettingsStore } = await import('@renderer/settings/settings.store');
const { tabSectionKey, isWorkspaceTab } = await import('@renderer/store/tabs/tabs.session');
const { isPlainQueryTab } = await import('@renderer/store/tabs/tabs.utils');
const { getTabKind } = await import('@host/renderer/tabKinds');
const { activateForTest } = await import('@host/renderer/testing/activateForTest');
const { openTab } = await import('@host/renderer/tabs');
const { updateTabPayload } = await import('@host/renderer/tabs');
const { sshRenderer } = await import('./index');

// The SSH tab kinds and close guard, registered as the app's startup does.
activateForTest(sshRenderer);

function openTerminal(sessionId?: string, live = true) {
  const id = openTab('ssh-terminal', { hostId: 'h1' }, { title: 'web' });
  if (sessionId) {
    updateTabPayload(id, 'ssh-terminal', payload => ({ ...payload, sessionId }));
    if (live) useSshStore.getState().setSessionStatus(sessionId, 'h1', { state: 'ready' });
  }
  return id;
}

/** Answer the confirm dialog the guard raised, if any (call after `await flush()`: it opens on the next tick). */
function answerConfirm(yes: boolean) {
  const dialog = useDialogStore.getState().dialogs.at(-1);
  expect(dialog?.type).toBe('confirm');
  useDialogStore.getState().closeDialog(dialog!.id, yes);
}

const flush = () => new Promise(r => setTimeout(r, 0));

/** The guard decides at once and opens its dialog once the dialog module has loaded. */
const dialogShown = () =>
  vi.waitFor(() => expect(useDialogStore.getState().dialogs.length).toBeGreaterThan(0));

beforeEach(() => {
  useTabsStore.setState({ tabs: [], activeTabId: null });
  useSshStore.setState({ sessions: {}, hosts: [] });
  useDialogStore.setState({ dialogs: [] });
  useSettingsStore.getState().setSetting('terminalConfirmClose', 'on');
  closeSession.mockClear();
});

describe('SSH terminal tabs', () => {
  it('are their own kind: not a query tab, not a database session', () => {
    const id = openTerminal();
    const tab = useTabsStore.getState().tabs.find(t => t.id === id)!;
    expect(isPlainQueryTab(tab)).toBe(false);
    expect(isWorkspaceTab(tab)).toBe(true);
    expect(tabSectionKey(tab)).toBe('ssh:h1');
    expect(tab.connectionId).toBe('');
    expect(tab.database).toBeUndefined();
  });

  it('asks before closing a tab whose session is live, and closes it on yes', async () => {
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    expect(useTabsStore.getState().tabs).toHaveLength(1); // still open, waiting

    await dialogShown();
    answerConfirm(true);
    await flush();
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(closeSession).toHaveBeenCalledWith('s1');
  });

  it('keeps the tab and the session when the user says no', async () => {
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    await dialogShown();
    answerConfirm(false);
    await flush();
    expect(useTabsStore.getState().tabs).toHaveLength(1);
    expect(closeSession).not.toHaveBeenCalled();
  });

  it('shows one dialog, not two, when close is clicked twice', async () => {
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    useTabsStore.getState().closeTab(id);
    await dialogShown();
    expect(useDialogStore.getState().dialogs).toHaveLength(1);
  });

  it('asks again on the next close when the dialog could not be shown', async () => {
    const confirm = vi
      .spyOn(useDialogStore.getState(), 'confirm')
      .mockRejectedValueOnce(new Error('no dialog'));
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    await flush();
    confirm.mockRestore();
    useTabsStore.getState().closeTab(id);
    await dialogShown();
    answerConfirm(true);
    await flush();
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });

  it('closes without asking when the session already ended', () => {
    const id = openTerminal('s1', false);
    useTabsStore.getState().closeTab(id);
    expect(useDialogStore.getState().dialogs).toHaveLength(0);
    expect(useTabsStore.getState().tabs).toHaveLength(0);
  });

  it('closes without asking once "don’t ask again" was chosen', () => {
    useSettingsStore.getState().setSetting('terminalConfirmClose', 'off');
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    expect(useDialogStore.getState().dialogs).toHaveLength(0);
    expect(closeSession).toHaveBeenCalledWith('s1');
  });

  it('asks once for a bulk close of several live terminals', async () => {
    const a = openTerminal('s1');
    const b = openTerminal('s2');
    useTabsStore.getState().closeTabs([a, b]);
    await dialogShown();
    expect(useDialogStore.getState().dialogs).toHaveLength(1);
    answerConfirm(true);
    await flush();
    expect(useTabsStore.getState().tabs).toHaveLength(0);
    expect(closeSession.mock.calls.map(c => c[0]).sort()).toEqual(['s1', 's2']);
  });

  it('turns the setting off when the user ticks "don’t ask again"', async () => {
    const id = openTerminal('s1');
    useTabsStore.getState().closeTab(id);
    await dialogShown();
    const dialog = useDialogStore.getState().dialogs.at(-1)!;
    dialog.checkbox?.onConfirm(true);
    answerConfirm(true);
    await flush();
    expect(useSettingsStore.getState().terminalConfirmClose).toBe('off');
  });
});

describe('SSH tabs saved before they were an extension’s', () => {
  it('come back as the same kind, on the same host, with their live session and own fields', () => {
    expect(
      getTabKind('ssh-terminal')?.migrateV1?.({
        isSshTerminalTab: true,
        sshHostId: 'h1',
        sshSessionId: 's1',
        sshCwd: '/srv'
      })
    ).toEqual({ hostId: 'h1', sessionId: 's1', cwd: '/srv' });
    expect(
      getTabKind('ssh-monitor')?.migrateV1?.({ isSshMonitorTab: true, sshHostId: 'h1' })
    ).toEqual({ hostId: 'h1', sessionId: undefined });
    expect(
      getTabKind('ssh-sftp')?.migrateV1?.({
        isSshSftpTab: true,
        sshHostId: 'h1',
        sftpState: { remotePath: '/var/log' }
      })
    ).toEqual({ hostId: 'h1', sessionId: undefined, sftp: { remotePath: '/var/log' } });
  });

  it('leave another kind’s record, and one without a host, alone', () => {
    expect(
      getTabKind('ssh-terminal')?.migrateV1?.({ isSshMonitorTab: true, sshHostId: 'h1' })
    ).toBe(undefined);
    expect(getTabKind('ssh-terminal')?.migrateV1?.({ isSshTerminalTab: true })).toBeUndefined();
  });
});
