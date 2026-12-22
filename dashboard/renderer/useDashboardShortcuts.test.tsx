// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { describe, expect, it, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { useDashboardShortcuts, isInteractiveTextInput } from './useDashboardShortcuts';

afterEach(() => {
  cleanup();
});

describe('isInteractiveTextInput', () => {
  it('identifies input and textarea elements', () => {
    const input = document.createElement('input');
    const textarea = document.createElement('textarea');
    const div = document.createElement('div');

    expect(isInteractiveTextInput(input)).toBe(true);
    expect(isInteractiveTextInput(textarea)).toBe(true);
    expect(isInteractiveTextInput(div)).toBe(false);
    expect(isInteractiveTextInput(null)).toBe(false);
  });

  it('identifies contenteditable elements', () => {
    const div = document.createElement('div');
    div.setAttribute('contenteditable', 'true');
    expect(isInteractiveTextInput(div)).toBe(true);
  });

  it('identifies elements inside a Monaco editor container', () => {
    const monacoContainer = document.createElement('div');
    monacoContainer.className = 'monaco-editor vs-dark';
    const spanInside = document.createElement('span');
    monacoContainer.appendChild(spanInside);
    document.body.appendChild(monacoContainer);

    expect(isInteractiveTextInput(spanInside)).toBe(true);
    document.body.removeChild(monacoContainer);
  });
});

describe('useDashboardShortcuts hook', () => {
  interface HarnessProps {
    isActive?: boolean;
    isDrawerOpen?: boolean;
    canUndo?: boolean;
    canRedo?: boolean;
    onUndo?: () => void;
    onRedo?: () => void;
  }

  function ShortcutHarness({
    isActive = true,
    isDrawerOpen = false,
    canUndo = true,
    canRedo = true,
    onUndo = () => {},
    onRedo = () => {}
  }: HarnessProps) {
    useDashboardShortcuts({
      tabId: 'tab-1',
      isActive,
      isDrawerOpen,
      canUndo,
      canRedo,
      onUndo,
      onRedo
    });

    return (
      <StrictMode>
        <div>
          <button type="button" data-testid="regular-button">
            Button
          </button>
          <input data-testid="text-input" />
          <textarea data-testid="text-area" />
          <div data-testid="editable-div" contentEditable />
          <div className="monaco-editor">
            <span data-testid="monaco-inner">Code</span>
          </div>
        </div>
      </StrictMode>
    );
  }

  it('triggers onUndo on Mod+Z and onRedo on Mod+Shift+Z or Mod+Y', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    render(<ShortcutHarness onUndo={onUndo} onRedo={onRedo} />);

    // Ctrl+Z (Undo)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);

    // Meta+Z (Undo on Mac)
    fireEvent.keyDown(window, { key: 'z', metaKey: true });
    expect(onUndo).toHaveBeenCalledTimes(2);

    // Ctrl+Shift+Z (Redo)
    fireEvent.keyDown(window, { key: 'z', ctrlKey: true, shiftKey: true });
    expect(onRedo).toHaveBeenCalledTimes(1);

    // Meta+Shift+Z (Redo on Mac)
    fireEvent.keyDown(window, { key: 'z', metaKey: true, shiftKey: true });
    expect(onRedo).toHaveBeenCalledTimes(2);

    // Ctrl+Y (Redo on Win/Linux)
    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(onRedo).toHaveBeenCalledTimes(3);

    // Meta+Y (Redo)
    fireEvent.keyDown(window, { key: 'y', metaKey: true });
    expect(onRedo).toHaveBeenCalledTimes(4);
  });

  it('does not trigger onUndo when canUndo is false, or onRedo when canRedo is false', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    render(<ShortcutHarness canUndo={false} canRedo={false} onUndo={onUndo} onRedo={onRedo} />);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(onRedo).not.toHaveBeenCalled();
  });

  it('is ignored when focus is in input, textarea, contenteditable, or Monaco editor', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    render(<ShortcutHarness onUndo={onUndo} onRedo={onRedo} />);

    const input = screen.getByTestId('text-input');
    const textarea = screen.getByTestId('text-area');
    const editable = screen.getByTestId('editable-div');
    const monacoInner = screen.getByTestId('monaco-inner');

    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();

    fireEvent.keyDown(editable, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();

    fireEvent.keyDown(monacoInner, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();
  });

  it('is disabled while the widget drawer is open', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    render(<ShortcutHarness isDrawerOpen={true} onUndo={onUndo} onRedo={onRedo} />);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'y', ctrlKey: true });
    expect(onRedo).not.toHaveBeenCalled();
  });

  it('is ignored when the dashboard tab is not active', () => {
    const onUndo = vi.fn();
    const onRedo = vi.fn();

    render(<ShortcutHarness isActive={false} onUndo={onUndo} onRedo={onRedo} />);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).not.toHaveBeenCalled();
  });

  it('cleans up window keydown listener on unmount under StrictMode', () => {
    const onUndo = vi.fn();
    const { unmount } = render(<ShortcutHarness onUndo={onUndo} />);

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1);

    unmount();

    fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
    expect(onUndo).toHaveBeenCalledTimes(1); // not called again
  });
});
