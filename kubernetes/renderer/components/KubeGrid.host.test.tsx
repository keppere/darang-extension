// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KubeGrid, type KubeGridColumn } from './KubeGrid';
import { openKubeLink } from '../openKubeObject';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {}
  },
  invoke: vi.fn()
}));

vi.mock('../openKubeObject', () => ({
  openKubeLink: vi.fn()
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('KubeGrid', () => {
  it('renders empty text in a block of its own when rows is empty', () => {
    const { container } = render(
      <KubeGrid
        clusterId="c1"
        columns={[{ name: 'Name', kind: 'text' }]}
        rows={[]}
        emptyText="No items found here"
      />
    );

    expect(screen.getByText('No items found here')).toBeDefined();
    // No grid container is rendered
    expect(container.querySelector('.abc-grid-container')).toBeNull();
  });

  it('renders kinds (link, status, age) and link click calls openKubeLink with target and namespace', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-01T12:00:00Z'));

    const columns: KubeGridColumn[] = [
      { name: 'Name', kind: 'link' },
      { name: 'Status', kind: 'status' },
      { name: 'Age', kind: 'age' }
    ];

    const rows = [
      {
        Name: 'my-pod',
        Status: 'Running',
        Age: '2026-11-01T11:59:00Z'
      }
    ];

    const links = [
      {
        Name: { kind: 'Pod', name: 'my-pod', namespace: 'default' }
      }
    ];

    render(
      <KubeGrid clusterId="c1" namespace="default" columns={columns} rows={rows} links={links} />
    );

    // Link rendering
    const link = screen.getByRole('link', { name: 'my-pod' });
    expect(link).toBeDefined();

    // Link click calls openKubeLink
    fireEvent.click(link);
    expect(openKubeLink).toHaveBeenCalledWith(
      'c1',
      { kind: 'Pod', name: 'my-pod', namespace: 'default' },
      'default'
    );

    // Status tone class
    const statusCell = screen.getByText('Running');
    expect(statusCell.className).toContain('abc-grid-status-success');

    // Age counts
    expect(screen.getByText('1m 0s')).toBeDefined();
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(screen.getByText('1m 5s')).toBeDefined();
  });

  it('sorts locally by header click on text and number columns', () => {
    const columns: KubeGridColumn[] = [
      { name: 'Name', kind: 'text' },
      { name: 'Restarts', kind: 'number' }
    ];

    const rows = [
      { Name: 'bravo', Restarts: 10 },
      { Name: 'alpha', Restarts: 2 },
      { Name: 'charlie', Restarts: 1 }
    ];

    render(<KubeGrid clusterId="c1" columns={columns} rows={rows} />);

    // Click 'Name' column header to sort ASC
    const nameHeader = screen.getByText('Name');
    fireEvent.click(nameHeader);

    // Check cells order
    let nameCells = screen.getAllByText(/alpha|bravo|charlie/);
    expect(nameCells.map(c => c.textContent)).toEqual(['alpha', 'bravo', 'charlie']);

    // Click 'Name' column header again to sort DESC
    fireEvent.click(nameHeader);
    nameCells = screen.getAllByText(/alpha|bravo|charlie/);
    expect(nameCells.map(c => c.textContent)).toEqual(['charlie', 'bravo', 'alpha']);

    // Click 'Restarts' column header to sort numerically ASC (1, 2, 10)
    const restartsHeader = screen.getByText('Restarts');
    fireEvent.click(restartsHeader);

    const restartCells = screen.getAllByText(/^(\d+)$/);
    expect(restartCells.map(c => c.textContent)).toEqual(['1', '2', '10']);

    // Click 'Restarts' again to sort numerically DESC (10, 2, 1)
    fireEvent.click(restartsHeader);
    const descRestartCells = screen.getAllByText(/^(\d+)$/);
    expect(descRestartCells.map(c => c.textContent)).toEqual(['10', '2', '1']);
  });

  it('preserves rowKey function across renders', () => {
    const columns: KubeGridColumn[] = [{ name: 'Name', kind: 'text' }];
    const rows = [{ Name: 'item-1' }, { Name: 'item-2' }];
    const rowKey = vi.fn((row: Record<string, unknown>) => String(row.Name));

    render(<KubeGrid clusterId="c1" columns={columns} rows={rows} rowKey={rowKey} />);

    expect(screen.getByText('item-1')).toBeDefined();
    expect(screen.getByText('item-2')).toBeDefined();
    expect(rowKey).toHaveBeenCalled();
  });
});
