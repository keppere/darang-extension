// @vitest-environment happy-dom
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});

import {
  SLASH_COMMANDS,
  SlashMenu,
  filterSlashCommands,
  type SlashMenuHandle
} from '@ext/notebook/renderer/SlashMenu';

afterEach(() => {
  cleanup();
});

describe('SlashMenu', () => {
  it('resets selectedIndex to 0 when filtering changes the items list', () => {
    const command = vi.fn();
    const menuRef = createRef<SlashMenuHandle>();
    const initialItems = filterSlashCommands('');
    expect(initialItems.length).toBeGreaterThan(4);

    const { rerender } = render(<SlashMenu ref={menuRef} items={initialItems} command={command} />);

    act(() => {
      for (let i = 0; i < 4; i += 1) {
        menuRef.current?.onKeyDown({
          event: new KeyboardEvent('keydown', { key: 'ArrowDown' })
        });
      }
    });

    const filteredItems = filterSlashCommands('red');
    expect(filteredItems.map(item => item.id)).toEqual([
      'color-text-red',
      'color-bg-red',
      'orderedList',
      'bulletList'
    ]);

    rerender(<SlashMenu ref={menuRef} items={filteredItems} command={command} />);

    expect(
      screen.getByTestId(`slash-item-${filteredItems[0].id}`).getAttribute('aria-selected')
    ).toBe('true');
    expect(
      screen.getByTestId(`slash-item-${filteredItems[3].id}`).getAttribute('aria-selected')
    ).toBe('false');

    act(() => {
      menuRef.current?.onKeyDown({
        event: new KeyboardEvent('keydown', { key: 'Enter' })
      });
    });
    expect(command).toHaveBeenCalledTimes(1);
    expect(command).toHaveBeenCalledWith(filteredItems[0]);
    expect(SLASH_COMMANDS.length).toBeGreaterThan(0);
  });

  it('places Page right after Text in unfiltered "/" and "+" menus so it is visible without scrolling (UAT-04)', () => {
    const bareItems = filterSlashCommands('');
    expect(bareItems[0]?.id).toBe('text');
    expect(bareItems[1]?.id).toBe('page');
  });

  it('ranks exact and prefix title matches above keyword substring hits for /red and usual queries (UAT-02)', () => {
    const cases: Array<[string, string]> = [
      ['red', 'color-text-red'],
      ['red background', 'color-bg-red'],
      ['blue', 'color-text-blue'],
      ['page', 'page'],
      ['emoji', 'emoji'],
      ['table', 'table'],
      ['code', 'codeBlock'],
      ['h1', 'h1'],
      ['todo', 'taskList'],
      ['default', 'color-default'],
      ['quote', 'blockquote'],
      ['bullet', 'bulletList'],
      ['number', 'orderedList'],
      ['divider', 'divider'],
      ['text', 'text']
    ];

    for (const [query, expectedFirstId] of cases) {
      const results = filterSlashCommands(query);
      expect(results[0]?.id, `query "${query}"`).toBe(expectedFirstId);
    }
  });
});
