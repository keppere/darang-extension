// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { KubeMergedLogsTab } from './KubeMergedLogsTab';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { api } = await import('@renderer/bridge/api');

let streamCallback: ((event: KubeStreamEvent) => void) | null = null;
const mockLogsSelectorStart = vi.fn().mockResolvedValue({ streamId: 's1' });

vi.mock('../kube.api', () => ({
  kubeApi: {
    logsSelectorStart: (...args: unknown[]) => mockLogsSelectorStart(...args),
    streamStop: vi.fn().mockResolvedValue(undefined),
    onStreamEvent: (cb: (event: KubeStreamEvent) => void) => {
      streamCallback = cb;
      return () => {
        if (streamCallback === cb) streamCallback = null;
      };
    }
  }
}));

vi.mock('@renderer/bridge/api', () => {
  const showSaveDialog = vi.fn((opts: unknown) => ({ channel: 'file:show-save-dialog', opts }));
  const write = vi.fn((opts: unknown) => ({ channel: 'file:write', opts }));
  return {
    api: {
      file: {
        showSaveDialog,
        write
      }
    },
    invoke: vi.fn(async (call?: { channel?: string }) => {
      if (call?.channel === 'file:show-save-dialog') return '/test/web-logs.log';
      if (call?.channel === 'file:write') return undefined;
      return undefined;
    })
  };
});

describe('KubeMergedLogsTab', () => {
  let clipboardText = '';

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.clearAllMocks();
    clipboardText = '';
    streamCallback = null;
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: vi.fn(async (text: string) => {
          clipboardText = text;
        })
      },
      configurable: true,
      writable: true
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  const testTab = {
    id: 'tab-merged',
    title: 'Logs · web',
    kubeClusterId: 'cluster-1',
    kubeTool: 'merged-logs',
    kubeToolArgs: {
      selector: {
        namespace: 'default',
        labelSelector: 'app=web',
        label: 'web'
      }
    }
  } as unknown as KubeTab;

  const sendData = async (data: string) => {
    await act(async () => {
      streamCallback?.({ id: 'cluster-1', streamId: 's1', kind: 'data', data });
      vi.advanceTimersByTime(150);
    });
  };

  it('Wrap on/off changes the line class', async () => {
    render(<KubeMergedLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('web-1/app  hello world\n');

    const wrapToggle = screen.getByRole('switch', { name: 'Wrap' });
    expect(wrapToggle).toBeDefined();

    // Default wrap is on (break-all whitespace-pre-wrap)
    const lineEl = screen.getByText('hello world').closest('div');
    expect(lineEl?.className).toContain('break-all');
    expect(lineEl?.className).toContain('whitespace-pre-wrap');

    // Toggle wrap off
    await act(async () => {
      fireEvent.click(wrapToggle);
    });

    expect(lineEl?.className).toContain('whitespace-pre');
    expect(lineEl?.className).not.toContain('break-all');
    expect(lineEl?.className).not.toContain('whitespace-pre-wrap');
  });

  it('Copy writes the shown (filtered) lines', async () => {
    render(<KubeMergedLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('web-1  error: Foo failed\nweb-2  info: ok\n');

    // Apply filter "foo"
    const filterInput = screen.getByPlaceholderText('Filter lines…');
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: 'foo' } });
    });

    const copyBtn = screen.getByRole('button', { name: /copy/i });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('web-1  error: Foo failed');
    expect(clipboardText).toBe('web-1  error: Foo failed');
  });

  it('Save… calls the dialog with the default name and writes the shown lines', async () => {
    render(<KubeMergedLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('web-1  first line\nweb-2  second line\n');

    const saveBtn = screen.getByRole('button', { name: /save/i });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    expect(api.file.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'web-logs.log'
      })
    );
    expect(api.file.write).toHaveBeenCalledWith({
      filePath: '/test/web-logs.log',
      content: 'web-1  first line\nweb-2  second line\n'
    });
  });

  it('highlights matched filter terms in the rendered merged log', async () => {
    render(<KubeMergedLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('web-1  error: Foo failed\n');

    const filterInput = screen.getByPlaceholderText('Filter lines…');
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: 'foo' } });
    });

    const mark = document.querySelector('mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('Foo');
    expect(mark?.className).toContain('bg-warning-subtle');
  });
});
