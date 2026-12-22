// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: {
      loadTabs: vi.fn(() => Promise.resolve({ tabs: [], activeTabId: null })),
      saveTabs: vi.fn(() => Promise.resolve())
    }
  },
  invoke: vi.fn()
}));

import { Pencil, RefreshCw, Scaling, ScrollText } from 'lucide-react';
import { ObjectActionBar } from './ObjectActionBar';
import type { ObjectActionDescriptor } from '../objectActions';

beforeEach(() => {
  if (typeof globalThis.requestAnimationFrame === 'undefined') {
    globalThis.requestAnimationFrame = cb => setTimeout(cb, 16);
    globalThis.cancelAnimationFrame = id => clearTimeout(id);
  }
  if (typeof globalThis.getComputedStyle === 'undefined') {
    globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  }
});

afterEach(() => {
  cleanup();
});

describe('ObjectActionBar', () => {
  const actions: ObjectActionDescriptor[] = [
    {
      id: 'logs',
      label: 'Logs',
      icon: ScrollText,
      disabled: false,
      loading: false
    },
    {
      id: 'scale',
      label: 'Scale',
      icon: Scaling,
      disabled: true,
      reason: 'This cluster is read-only',
      loading: false
    },
    {
      id: 'edit',
      label: 'Edit YAML',
      icon: Pencil,
      disabled: false,
      loading: false
    },
    {
      id: 'refresh',
      label: 'Refresh',
      icon: RefreshCw,
      disabled: false,
      loading: false
    }
  ];

  it('renders the buttons in order with the accessible names', () => {
    render(<ObjectActionBar actions={actions} onAction={() => undefined} />);

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(4);
    expect(buttons.map(b => b.getAttribute('aria-label'))).toEqual([
      'Logs',
      'Scale',
      'Edit YAML',
      'Refresh'
    ]);
  });

  function hoverTrigger(el: HTMLElement) {
    fireEvent(el, new window.PointerEvent('pointerenter', { pointerType: 'mouse' }));
    fireEvent(el, new window.MouseEvent('mouseenter', { bubbles: true }));
    fireEvent(
      el,
      new window.MouseEvent('mousemove', { bubbles: true, movementX: 5, movementY: 5 })
    );
  }

  it('hovering shows the tooltip text after delay', async () => {
    render(<ObjectActionBar actions={actions} onAction={() => undefined} />);

    const logsBtn = screen.getByRole('button', { name: 'Logs' });
    const triggerSpan = logsBtn.parentElement!;

    hoverTrigger(triggerSpan);

    const tooltip = await screen.findByText('Logs');
    expect(tooltip).toBeDefined();
  });

  it('a disabled slot shows the reason in the tooltip', async () => {
    render(<ObjectActionBar actions={actions} onAction={() => undefined} />);

    const scaleBtn = screen.getByRole('button', { name: 'Scale' });
    expect(scaleBtn.hasAttribute('disabled')).toBe(true);

    const triggerSpan = scaleBtn.parentElement!;
    // Span has tabIndex 0 only while disabled
    expect(triggerSpan.getAttribute('tabindex')).toBe('0');

    hoverTrigger(triggerSpan);

    const tooltip = await screen.findByText('Scale: This cluster is read-only');
    expect(tooltip).toBeDefined();
  });

  it('keyboard focus on a disabled slot trigger span shows the reason', async () => {
    render(<ObjectActionBar actions={actions} onAction={() => undefined} />);

    const scaleBtn = screen.getByRole('button', { name: 'Scale' });
    const triggerSpan = scaleBtn.parentElement!;

    fireEvent.focus(triggerSpan);

    const tooltip = await screen.findByText('Scale: This cluster is read-only');
    expect(tooltip).toBeDefined();
  });

  it('enabled button trigger span does not have tabIndex', () => {
    render(<ObjectActionBar actions={actions} onAction={() => undefined} />);

    const logsBtn = screen.getByRole('button', { name: 'Logs' });
    const triggerSpan = logsBtn.parentElement!;
    expect(triggerSpan.getAttribute('tabindex')).toBeNull();
  });

  it('a click reports which action it was', () => {
    const onAction = vi.fn();
    render(<ObjectActionBar actions={actions} onAction={onAction} />);

    fireEvent.click(screen.getByRole('button', { name: 'Edit YAML' }));
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(onAction.mock.calls.map(c => c[0])).toEqual(['edit', 'refresh']);
  });
});
