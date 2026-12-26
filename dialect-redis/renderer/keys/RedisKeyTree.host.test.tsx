// @vitest-environment happy-dom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeyTreeRow } from '@ext/dialect-redis/shared/redisKeyTree';
import { RedisKeyTree } from './RedisKeyTree';

const folder = (isExpanded: boolean): KeyTreeRow => ({
  kind: 'folder',
  id: 'folder:user',
  path: 'user',
  name: 'user',
  isEmptySegment: false,
  depth: 0,
  keyCount: 1,
  isExpanded
});
const leaf: Extract<KeyTreeRow, { kind: 'key' }> = {
  kind: 'key',
  id: 'key:user:1',
  name: '1',
  depth: 1,
  key: { bytes: 'dXNlcjox', display: 'user:1', isUtf8: true },
  folderPath: 'user'
};

function Harness({ onSelectKey }: { onSelectKey: () => void }) {
  const [isExpanded, setIsExpanded] = useState(false);
  return (
    <RedisKeyTree
      rows={isExpanded ? [folder(true), leaf] : [folder(false)]}
      keyTypes={{}}
      selectedKeyBytes={null}
      isVisible
      emptyText=""
      onToggleFolder={() => setIsExpanded(open => !open)}
      onSelectKey={onSelectKey}
      onKeyVisible={vi.fn()}
    />
  );
}

describe('RedisKeyTree', () => {
  // happy-dom lays nothing out, and a virtual list draws only what fits.
  beforeEach(() => {
    for (const side of ['offsetHeight', 'offsetWidth'] as const) {
      vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800);
    }
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('opens a folder and a key with the keyboard, keeping the focus on the tree', () => {
    const onSelectKey = vi.fn();
    render(<Harness onSelectKey={onSelectKey} />);
    const tree = screen.getByRole('tree');
    tree.focus();
    const first = tree.getAttribute('aria-activedescendant');
    for (const key of ['ArrowRight', 'ArrowDown', 'Enter']) fireEvent.keyDown(tree, { key });
    expect(onSelectKey.mock.calls).toEqual([[leaf.key]]);
    expect(tree.getAttribute('aria-activedescendant')).not.toBe(first);
    expect(document.activeElement).toBe(tree);
  });

  it('goes on with the keyboard from a clicked row', () => {
    const onSelectKey = vi.fn();
    render(<Harness onSelectKey={onSelectKey} />);
    const tree = screen.getByRole('tree');
    const folderRow = screen.getByTestId('redis-folder-row');
    folderRow.focus();
    fireEvent.click(folderRow);
    expect(document.activeElement).toBe(tree);
    for (const key of ['ArrowDown', ' ']) fireEvent.keyDown(tree, { key });
    expect(onSelectKey.mock.calls).toEqual([[leaf.key]]);
  });
});
