// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REMOVE } from '@ext/kubernetes/renderer/editing';
import { EditableMap } from './EditableMap';
import { LiveController, makeController } from './testController';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { useDialogStore } = await import('@renderer/store/dialog.store');

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    schema: {},
    query: {},
    session: { loadTabs: vi.fn(), saveTabs: vi.fn() }
  },
  invoke: vi.fn()
}));

const live = { metadata: { labels: { app: 'web', tier: 'frontend' } } };
const path = ['metadata', 'labels'];

function setup(
  object: unknown = live,
  opts?: Parameters<typeof makeController>[1],
  strict = false
) {
  const kit = makeController(object, opts);
  const tree = (
    <LiveController kit={kit}>
      <EditableMap path={path} label="Labels" clusterId="c1" />
    </LiveController>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return kit;
}

/** The grid cell showing this text. */
const cell = (text: string) => {
  const found = screen.getAllByText(text).find(el => el.closest('.abc-grid-cell'));
  if (!found) throw new Error(`no cell shows ${text}`);
  return found.closest('.abc-grid-cell') as HTMLElement;
};
const editCell = (text: string, value: string) => {
  fireEvent.doubleClick(cell(text));
  const input = document.querySelector('.abc-grid-cell-input') as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
};
const select = (text: string) => fireEvent.mouseDown(cell(text), { button: 0 });

describe('EditableMap', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows the pairs of the object in a grid, and the plain pairs without a controller', () => {
    setup();
    expect(cell('app')).toBeTruthy();
    expect(cell('frontend')).toBeTruthy();
    cleanup();
    render(
      <EditableMap path={path} label="Labels" clusterId="c1" fallbackEntries={[['k', 'v']]} />
    );
    expect(screen.getByText('k')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(document.querySelector('.abc-grid-container')).toBeNull();
  });

  it('edits a value with a double click and writes the whole new map', () => {
    const { controller } = setup();
    editCell('web', 'api');
    expect(controller.set).toHaveBeenCalledWith(
      { path, control: { type: 'map' } },
      { app: 'api', tier: 'frontend' }
    );
    // The cell is drawn as changed.
    expect(cell('api').className).toContain('abc-grid-dirty-cell');
  });

  it('adds an empty pair, which takes its key when it is typed, and refuses a key that is already there', () => {
    const alert = vi.spyOn(useDialogStore.getState(), 'alert').mockResolvedValue();
    const { controller } = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Add Labels' }));
    expect(controller.set).toHaveBeenLastCalledWith(
      { path, control: { type: 'map' } },
      { app: 'web', tier: 'frontend', '': '' }
    );
    // The new pair is the third row: its key cell shows nothing, so it is the empty cell of the Key column.
    const empties = document.querySelectorAll('.abc-grid-cell');
    expect(empties.length).toBeGreaterThan(0);
    fireEvent.doubleClick(Array.from(empties).filter(c => c.textContent === '')[0]);
    const input = document.querySelector('.abc-grid-cell-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'app' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/app is already there/));
  });

  it('removes the selected pair, keeps it struck through, restores it, and removing the last one writes REMOVE', () => {
    const kit = setup({ metadata: { labels: { only: '1' } } });
    const { controller } = kit;
    select('only');
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected Labels' }));
    expect(controller.set).toHaveBeenLastCalledWith({ path, control: { type: 'map' } }, REMOVE);
    // Still on screen, as a deleted row.
    expect(cell('only').className).toContain('abc-grid-deleted-row-cell');
    select('only');
    fireEvent.click(screen.getByRole('button', { name: 'Restore selected Labels' }));
    expect(kit.edits.size).toBe(0);
    expect(cell('only').className).not.toContain('abc-grid-deleted-row-cell');
  });

  it('can add the first pair to an object that has none', () => {
    const { controller } = setup({ metadata: {} });
    fireEvent.click(screen.getByRole('button', { name: 'Add Labels' }));
    expect(controller.set).toHaveBeenCalledWith({ path, control: { type: 'map' } }, { '': '' });
  });

  it('Revert takes the whole block back', () => {
    const kit = setup();
    editCell('web', 'api');
    act(() => fireEvent.click(screen.getByRole('button', { name: 'Revert Labels' })));
    expect(kit.controller.revert).toHaveBeenCalledWith(path);
    expect(cell('web')).toBeTruthy();
  });

  it('is the plain pairs when editing is off', () => {
    setup(live, { enabled: false, disabledReason: 'This cluster is read-only' });
    expect(screen.getByText('app')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('works under StrictMode', () => {
    setup(live, undefined, true);
    expect(screen.getAllByRole('button', { name: 'Add Labels' })).toHaveLength(1);
  });
});
