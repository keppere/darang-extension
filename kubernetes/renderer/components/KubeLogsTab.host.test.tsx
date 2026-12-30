// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KubeTab } from '../kubeTabs';
import type { KubeStreamEvent } from '@ext/kubernetes/shared/types';
import { KubeLogsTab } from './KubeLogsTab';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { api } = await import('@renderer/bridge/api');

let streamCallback: ((event: KubeStreamEvent) => void) | null = null;
const mockLogsStart = vi.fn().mockResolvedValue({ streamId: 's1' });
const mockObject = vi.fn().mockResolvedValue(
  JSON.stringify({
    spec: {
      containers: [{ name: 'app' }]
    }
  })
);

vi.mock('../kube.api', () => ({
  kubeApi: {
    object: (...args: unknown[]) => mockObject(...args),
    logsStart: (...args: unknown[]) => mockLogsStart(...args),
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
      if (call?.channel === 'file:show-save-dialog') return '/test/my-pod-app.log';
      if (call?.channel === 'file:write') return undefined;
      return undefined;
    })
  };
});

describe('KubeLogsTab', () => {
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
    id: 'tab-1',
    title: 'Logs · my-pod',
    kubeClusterId: 'cluster-1',
    kubeObject: { namespace: 'default', name: 'my-pod' },
    kubeContainer: 'app'
  } as unknown as KubeTab;

  const sendData = async (data: string) => {
    await act(async () => {
      streamCallback?.({ id: 'cluster-1', streamId: 's1', kind: 'data', data });
      vi.advanceTimersByTime(150);
    });
  };

  it('Wrap on/off changes the line class', async () => {
    render(<KubeLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('hello world\n');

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
    render(<KubeLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('error: Foo failed\ninfo: ok\n');

    // Apply filter "foo"
    const filterInput = screen.getByPlaceholderText('Filter lines…');
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: 'foo' } });
    });

    const copyBtn = screen.getByRole('button', { name: /copy/i });
    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('error: Foo failed');
    expect(clipboardText).toBe('error: Foo failed');
  });

  it('Save… calls the dialog with the default name and writes the shown lines', async () => {
    render(<KubeLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('first line\nsecond line\n');

    const saveBtn = screen.getByRole('button', { name: /save/i });
    await act(async () => {
      fireEvent.click(saveBtn);
    });

    expect(api.file.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'my-pod-app.log'
      })
    );
    expect(api.file.write).toHaveBeenCalledWith({
      filePath: '/test/my-pod-app.log',
      content: 'first line\nsecond line\n'
    });
  });

  it('highlights matched filter terms in the rendered log', async () => {
    render(<KubeLogsTab tab={testTab} />);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    await sendData('error: Foo failed\n');

    const filterInput = screen.getByPlaceholderText('Filter lines…');
    await act(async () => {
      fireEvent.change(filterInput, { target: { value: 'foo' } });
    });

    const mark = document.querySelector('mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('Foo');
    expect(mark?.className).toContain('bg-warning-subtle');
  });

  it('a 20 000-line buffer still renders only what it rendered before', async () => {
    render(<KubeLogsTab tab={testTab} />);

    // Wait for initial mount and container setup
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    // Send 25,000 lines
    const bigChunk = Array.from({ length: 25_000 }, (_, i) => `line-${i}`).join('\n') + '\n';
    await sendData(bigChunk);

    const logContainer = screen.getByRole('log');
    // Lines rendered should not exceed SHOWN_LINES (2,000)
    expect(logContainer.children.length).toBeLessThanOrEqual(2_000);
    expect(logContainer.children.length).toBe(2_000);
    expect(screen.getByText(/older lines are not kept/)).toBeTruthy();
  });
});
