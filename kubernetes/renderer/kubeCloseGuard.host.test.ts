// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => ({}) });
});

import { guardKubeStreamClose, __resetKubeCloseGuardForTests } from './kubeCloseGuard';
import { useKubeLiveStreamsStore } from './kubeLiveStreams.store';
import { useSettingsStore } from '@host/renderer/settings';
import type { KubeTab } from './kubeTabs';

// Loaded the way the guard loads it, so both see one store.
const { useDialogStore } = await import('@renderer/store/dialog.store');

const tab = (id: string) => ({ id, title: `sh ${id}` }) as unknown as KubeTab;

describe('guardKubeStreamClose', () => {
  let confirmMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    __resetKubeCloseGuardForTests();
    useKubeLiveStreamsStore.setState({ live: {} });
    useSettingsStore.setState({ terminalConfirmClose: 'on' } as never);
    confirmMock = vi.fn();
    useDialogStore.setState({ confirm: confirmMock as never });
  });

  it('lets a tab with no live session close without asking', () => {
    expect(guardKubeStreamClose([tab('a')], vi.fn())).toBe(false);
    expect(confirmMock).not.toHaveBeenCalled();
  });

  it('asks before ending a live shell and keeps the tab on Keep open', async () => {
    useKubeLiveStreamsStore.getState().setLive('a', 'shell');
    confirmMock.mockResolvedValue(false);
    const proceed = vi.fn();
    expect(guardKubeStreamClose([tab('a')], proceed)).toBe(true);
    await vi.waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
    expect(proceed).not.toHaveBeenCalled();
  });

  it('closes after Close and stop, without asking again on the re-run', async () => {
    useKubeLiveStreamsStore.getState().setLive('a', 'terminal');
    confirmMock.mockResolvedValue(true);
    const proceed = vi.fn(() => {
      expect(guardKubeStreamClose([tab('a')], proceed)).toBe(false);
    });
    expect(guardKubeStreamClose([tab('a')], proceed)).toBe(true);
    await vi.waitFor(() => expect(proceed).toHaveBeenCalledTimes(1));
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it('does not ask again when another guard stops the same close for its own question (review)', async () => {
    useKubeLiveStreamsStore.getState().setLive('a', 'shell');
    confirmMock.mockResolvedValue(true);
    const proceed = vi.fn();
    expect(guardKubeStreamClose([tab('a')], proceed)).toBe(true);
    await vi.waitFor(() => expect(proceed).toHaveBeenCalledTimes(1));
    // The re-run passes this guard, a later guard asks its question, and its own re-run comes back here.
    expect(guardKubeStreamClose([tab('a')], proceed)).toBe(false);
    expect(guardKubeStreamClose([tab('a')], proceed)).toBe(false);
    expect(confirmMock).toHaveBeenCalledTimes(1);
  });

  it('does not stack a second dialog for a second click', async () => {
    useKubeLiveStreamsStore.getState().setLive('a', 'shell');
    confirmMock.mockReturnValue(new Promise(() => undefined));
    expect(guardKubeStreamClose([tab('a')], vi.fn())).toBe(true);
    expect(guardKubeStreamClose([tab('a')], vi.fn())).toBe(true);
    await vi.waitFor(() => expect(confirmMock).toHaveBeenCalledTimes(1));
  });

  it('stays quiet when the terminal-close setting is off', () => {
    useKubeLiveStreamsStore.getState().setLive('a', 'shell');
    useSettingsStore.setState({ terminalConfirmClose: 'off' } as never);
    expect(guardKubeStreamClose([tab('a')], vi.fn())).toBe(false);
  });
});
