// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OverviewTable, OverviewTableEdit } from '@ext/kubernetes/renderer/overview/types';
import { EditableTable } from './EditableTable';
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
const openKubeLink = vi.hoisted(() => vi.fn());
vi.mock('@ext/kubernetes/renderer/openKubeObject', () => ({ openKubeLink }));

const live = {
  spec: {
    containers: [
      {
        name: 'app',
        env: [
          { name: 'A', value: '1' },
          { name: 'B', value: '2' },
          { name: 'FROM', valueFrom: { secretKeyRef: { name: 's', key: 'k' } } }
        ],
        ports: [
          { name: 'http', containerPort: 80, protocol: 'TCP' },
          { name: 'metrics', containerPort: 9090, protocol: 'TCP' }
        ]
      }
    ]
  }
};

const envTable: OverviewTable = {
  headers: ['Name', 'Value', 'From'],
  kinds: ['text', 'text', 'link'],
  lines: [
    ['A', '1', '—'],
    ['B', '2', '—'],
    ['FROM', '—', 'Secret s/k']
  ],
  links: [
    [undefined, undefined, undefined],
    [],
    [undefined, undefined, { kind: 'Secret', name: 's' }]
  ]
};
const envPath = ['spec', 'containers', 0, 'env'];
const envEdit: OverviewTableEdit = {
  path: envPath,
  key: 'name',
  columns: [
    { field: ['name'], control: { type: 'string' } },
    { field: ['value'], control: { type: 'string' } },
    undefined
  ],
  addable: true,
  removable: true,
  lockedWhenItemHas: ['valueFrom']
};
const portsTable: OverviewTable = {
  headers: ['Name', 'Port', 'Protocol'],
  lines: [
    ['http', '80', 'TCP'],
    ['metrics', '9090', 'TCP']
  ]
};
const portsPath = ['spec', 'containers', 0, 'ports'];
const portsEdit: OverviewTableEdit = {
  path: portsPath,
  columns: [
    undefined,
    { field: ['containerPort'], control: { type: 'int', min: 1, max: 65535 } },
    undefined
  ],
  addable: true,
  removable: true
};

function setup(
  table: OverviewTable,
  edit: OverviewTableEdit,
  opts?: Parameters<typeof makeController>[1],
  strict = false
) {
  const kit = makeController(live, opts);
  const tree = (
    <LiveController kit={kit}>
      <EditableTable
        table={table}
        edit={edit}
        label="Ports"
        clusterId="c1"
        namespace="default"
        idle={<div>idle grid</div>}
      />
    </LiveController>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return kit;
}

/** The grid cell showing this text (the n-th one when several do). */
const cell = (text: string, n = 0) => {
  const found = screen.getAllByText(text).filter(el => el.closest('.abc-grid-cell'));
  if (!found[n]) throw new Error(`no cell shows ${text}`);
  return found[n].closest('.abc-grid-cell') as HTMLElement;
};
const editCell = (text: string, value: string, n = 0) => {
  fireEvent.doubleClick(cell(text, n));
  const input = document.querySelector('.abc-grid-cell-input') as HTMLInputElement;
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: 'Enter' });
};
const select = (text: string, n = 0) => fireEvent.mouseDown(cell(text, n), { button: 0 });

describe('EditableTable', () => {
  afterEach(() => {
    cleanup();
    openKubeLink.mockClear();
    vi.restoreAllMocks();
  });

  it('draws the idle grid without a controller or while editing is off', () => {
    render(
      <EditableTable table={envTable} edit={envEdit} clusterId="c1" idle={<div>idle grid</div>} />
    );
    expect(screen.getByText('idle grid')).toBeTruthy();
    cleanup();
    setup(envTable, envEdit, { enabled: false });
    expect(screen.getByText('idle grid')).toBeTruthy();
  });

  it('edits a cell and writes the whole new list', () => {
    const { controller } = setup(envTable, envEdit);
    editCell('1', 'one');
    expect(controller.set).toHaveBeenCalledWith({ path: envPath, control: { type: 'list' } }, [
      { name: 'A', value: 'one' },
      { name: 'B', value: '2' },
      { name: 'FROM', valueFrom: { secretKeyRef: { name: 's', key: 'k' } } }
    ]);
    expect(cell('one').className).toContain('abc-grid-dirty-cell');
  });

  it('a line with a field the table cannot show is read-only and cannot be removed', () => {
    const kit = setup(envTable, envEdit);
    // Its value cell is the page text, and a double click does not open an editor on it that would write.
    fireEvent.doubleClick(cell('Secret s/k'));
    expect(kit.controller.set).not.toHaveBeenCalled();
    select('FROM');
    expect(screen.queryByRole('button', { name: 'Delete selected Ports' })).toBeNull();
    select('A');
    expect(screen.getByRole('button', { name: 'Delete selected Ports' })).toBeTruthy();
  });

  it('removes a line, keeps it struck through in its place, and Restore puts it back', () => {
    const kit = setup(portsTable, portsEdit);
    select('http');
    fireEvent.click(screen.getByRole('button', { name: 'Delete selected Ports' }));
    expect(kit.controller.set).toHaveBeenCalledWith(
      { path: portsPath, control: { type: 'list' } },
      [{ name: 'metrics', containerPort: 9090, protocol: 'TCP' }]
    );
    // The deleted line is still shown, struck through; the other one still says "metrics".
    expect(cell('http').className).toContain('abc-grid-deleted-row-cell');
    expect(cell('metrics').className).not.toContain('abc-grid-deleted-row-cell');
    select('http');
    fireEvent.click(screen.getByRole('button', { name: 'Restore selected Ports' }));
    expect(kit.edits.size).toBe(0);
    expect(cell('http').className).not.toContain('abc-grid-deleted-row-cell');
  });

  it('removes the selected line with the Delete key', () => {
    const kit = setup(portsTable, portsEdit);
    select('metrics');
    fireEvent.keyDown(cell('metrics'), { key: 'Delete' });
    expect(kit.controller.set).toHaveBeenCalledWith(
      { path: portsPath, control: { type: 'list' } },
      [{ name: 'http', containerPort: 80, protocol: 'TCP' }]
    );
  });

  it('adds a line from newItem, marked as new, and its cells can be edited', () => {
    const kit = setup(portsTable, { ...portsEdit, newItem: { containerPort: 8080 } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Ports' }));
    expect(kit.controller.set).toHaveBeenCalledWith(
      { path: portsPath, control: { type: 'list' } },
      [...live.spec.containers[0].ports, { containerPort: 8080 }]
    );
    expect(cell('8080').className).toContain('abc-grid-dirty-cell');
    editCell('8080', '8081');
    expect(kit.controller.set).toHaveBeenLastCalledWith(
      { path: portsPath, control: { type: 'list' } },
      [...live.spec.containers[0].ports, { containerPort: 8081 }]
    );
  });

  it('refuses a port that is not a number in range, and says why', () => {
    const alert = vi.spyOn(useDialogStore.getState(), 'alert').mockResolvedValue();
    const { controller } = setup(portsTable, portsEdit);
    editCell('80', '70000');
    expect(alert).toHaveBeenCalledWith(expect.stringMatching(/Port: Must be at most 65535/));
    expect(controller.set).not.toHaveBeenCalled();
  });

  it('shows an edited cell as edited and Revert takes the table back', () => {
    const kit = setup(portsTable, portsEdit);
    editCell('9090', '9091');
    expect(cell('9091').className).toContain('abc-grid-dirty-cell');
    fireEvent.click(screen.getByRole('button', { name: 'Revert Ports' }));
    expect(kit.controller.revert).toHaveBeenCalledWith(portsPath);
    expect(cell('9090')).toBeTruthy();
  });

  it('opens a link cell of a line that cannot be edited', () => {
    setup(envTable, envEdit);
    fireEvent.click(screen.getByRole('link', { name: 'Secret s/k' }));
    expect(openKubeLink).toHaveBeenCalledWith('c1', { kind: 'Secret', name: 's' }, 'default');
  });

  it('works under StrictMode', () => {
    setup(portsTable, portsEdit, undefined, true);
    expect(screen.getAllByRole('button', { name: 'Add Ports' })).toHaveLength(1);
  });

  it('keeps two identical lines apart: each keeps its own read-only text', () => {
    const twin = {
      spec: {
        tolerations: [
          { operator: 'Exists', effect: 'NoSchedule' },
          { operator: 'Exists', effect: 'NoSchedule' }
        ]
      }
    };
    const kit = makeController(twin);
    const table: OverviewTable = {
      headers: ['Operator', 'Source'],
      lines: [
        ['Exists', 'first'],
        ['Exists', 'second']
      ]
    };
    const edit: OverviewTableEdit = {
      path: ['spec', 'tolerations'],
      columns: [{ field: ['operator'], control: { type: 'string' } }, undefined],
      removable: true
    };
    render(
      <LiveController kit={kit}>
        <EditableTable table={table} edit={edit} clusterId="c1" idle={<div>idle</div>} />
      </LiveController>
    );
    // Both lines are the same item, and each still says its own text (before, both took the first original's).
    expect(screen.getByText('first')).toBeTruthy();
    expect(screen.getByText('second')).toBeTruthy();
  });
});
