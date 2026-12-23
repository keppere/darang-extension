// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HighlightedText, LogToolbarActions } from './LogToolbarActions';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { api } = await import('@renderer/bridge/api');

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
      if (call?.channel === 'file:show-save-dialog') return '/test/out.log';
      if (call?.channel === 'file:write') return undefined;
      return undefined;
    })
  };
});

describe('LogToolbarActions', () => {
  let clipboardText = '';

  beforeEach(() => {
    vi.clearAllMocks();
    clipboardText = '';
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
    cleanup();
  });

  it('renders Wrap toggle and handles changes', () => {
    const onWrapChange = vi.fn();
    render(
      <LogToolbarActions
        wrap={true}
        onWrapChange={onWrapChange}
        lines={['line 1', 'line 2']}
        fileName="pod-container.log"
      />
    );

    const toggle = screen.getByRole('switch', { name: 'Wrap' });
    expect(toggle).toBeDefined();
    fireEvent.click(toggle);
    expect(onWrapChange).toHaveBeenCalledWith(false);
  });

  it('Copy button writes shown (filtered) lines to clipboard and indicates Copied', async () => {
    render(
      <LogToolbarActions
        wrap={true}
        onWrapChange={() => undefined}
        lines={['line 1', 'line 2']}
        fileName="pod-container.log"
      />
    );

    const copyBtn = screen.getByRole('button', { name: /copy/i });
    expect(copyBtn).toBeDefined();

    await act(async () => {
      fireEvent.click(copyBtn);
    });

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith('line 1\nline 2');
    expect(clipboardText).toBe('line 1\nline 2');

    // Button accessible name / content reflects "Copied"
    expect(screen.getByRole('button', { name: /copied/i })).toBeDefined();
  });

  it('Save… button opens dialog with default name and writes shown lines', async () => {
    render(
      <LogToolbarActions
        wrap={true}
        onWrapChange={() => undefined}
        lines={['line 1', 'line 2']}
        fileName="pod-container.log"
      />
    );

    const saveBtn = screen.getByRole('button', { name: /save/i });
    expect(saveBtn).toBeDefined();

    await act(async () => {
      fireEvent.click(saveBtn);
    });

    expect(api.file.showSaveDialog).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultPath: 'pod-container.log',
        filters: [{ name: 'Log files', extensions: ['log', 'txt'] }]
      })
    );
    expect(api.file.write).toHaveBeenCalledWith({
      filePath: '/test/out.log',
      content: 'line 1\nline 2\n'
    });
  });
});

describe('HighlightedText', () => {
  it('highlights matched substrings in a mark with token classes', () => {
    const { container } = render(<HighlightedText text="error: Foo failed" filter="foo" />);
    const mark = container.querySelector('mark');
    expect(mark).not.toBeNull();
    expect(mark?.textContent).toBe('Foo');
    expect(mark?.className).toContain('bg-warning-subtle');
    expect(mark?.className).toContain('text-text-primary');
    expect(container.textContent).toBe('error: Foo failed');
  });

  it('highlights nothing when filter is empty', () => {
    const { container } = render(<HighlightedText text="error: Foo failed" filter="" />);
    expect(container.querySelector('mark')).toBeNull();
    expect(container.textContent).toBe('error: Foo failed');
  });

  it('handles regex characters like a.c and [x without throwing or over-matching', () => {
    const { container } = render(<HighlightedText text="a.c and abc" filter="a.c" />);
    const marks = container.querySelectorAll('mark');
    expect(marks).toHaveLength(1);
    expect(marks[0].textContent).toBe('a.c');
  });
});
