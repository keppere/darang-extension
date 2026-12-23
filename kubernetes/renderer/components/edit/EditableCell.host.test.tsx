// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REMOVE } from '@ext/kubernetes/renderer/editing';
import type { OverviewEdit } from '@ext/kubernetes/renderer/overview/types';
import { EditableCell } from './EditableCell';
import { OverviewEditContext } from './editContext';
import { makeController } from './testController';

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
// The real Select is a popup; a native one keeps these tests about the editing, not the popup.
vi.mock('@renderer/components/ui/Select', () => ({
  Select: ({
    options,
    value,
    onChange,
    ...rest
  }: {
    options: Array<{ value: string; label: string }>;
    value: string;
    onChange: (e: { target: { value: string } }) => void;
  } & Record<string, unknown>) => (
    <select
      aria-label={rest['aria-label'] as string}
      value={value}
      onChange={e => onChange({ target: { value: e.target.value } })}
    >
      {options.map(o => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  )
}));

const live = { spec: { replicas: 3, paused: false, strategy: { type: 'RollingUpdate' } } };
const replicas: OverviewEdit = { path: ['spec', 'replicas'], control: { type: 'int', min: 0 } };

function setup(edit: OverviewEdit, opts?: Parameters<typeof makeController>[1], strict = false) {
  const kit = makeController(live, opts);
  const tree = (
    <OverviewEditContext.Provider value={kit.controller}>
      <EditableCell edit={edit} display="3 / 3 ready" label="Replicas" />
    </OverviewEditContext.Provider>
  );
  render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  return kit;
}

describe('EditableCell', () => {
  afterEach(cleanup);

  it('is only the text without a controller', () => {
    render(<EditableCell edit={replicas} display="3 / 3 ready" label="Replicas" />);
    expect(screen.getByText('3 / 3 ready')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('opens on double click with the raw value, commits on Enter into the draft', () => {
    const { controller } = setup(replicas);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' }) as HTMLInputElement;
    expect(input.value).toBe('3');
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(controller.set).toHaveBeenCalledWith(
      { path: replicas.path, control: replicas.control },
      5
    );
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('opens on Enter or F2 from the keyboard', () => {
    setup(replicas);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Edit Replicas' }), { key: 'F2' });
    expect(screen.getByRole('textbox', { name: 'Replicas' })).toBeTruthy();
  });

  it('Esc cancels and changes nothing, even though the input then loses focus', () => {
    const { controller } = setup(replicas);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: '9' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    fireEvent.blur(input);
    expect(controller.set).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps a value that does not parse open, with the reason', () => {
    const { controller } = setup(replicas);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: 'abc' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toMatch(/integer/i);
    expect(controller.set).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: '-1' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toMatch(/at least 0/);
  });

  it('commits on blur', () => {
    const { controller } = setup(replicas);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: '4' } });
    fireEvent.blur(input);
    expect(controller.set).toHaveBeenCalledTimes(1);
  });

  it('a clearable empty value removes the field', () => {
    const edit: OverviewEdit = {
      path: ['spec', 'replicas'],
      control: { type: 'int' },
      clearable: true
    };
    const { controller } = setup(edit);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(controller.set).toHaveBeenCalledWith(expect.anything(), REMOVE);
  });

  it('uses a choice for a flag and an enum, and choosing commits', () => {
    const paused: OverviewEdit = { path: ['spec', 'paused'], control: { type: 'bool' } };
    const kit = setup(paused);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Replicas' }), {
      target: { value: 'true' }
    });
    expect(kit.controller.set).toHaveBeenCalledWith(expect.anything(), true);
    cleanup();
    const type: OverviewEdit = {
      path: ['spec', 'strategy', 'type'],
      control: { type: 'enum', options: ['RollingUpdate', 'Recreate'] }
    };
    const kit2 = setup(type);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Replicas' }), {
      target: { value: 'Recreate' }
    });
    expect(kit2.controller.set).toHaveBeenCalledWith(expect.anything(), 'Recreate');
  });

  it('shows an edited value with a dot, and Revert takes it back', () => {
    const kit = setup(replicas);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: '8' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    cleanup();
    render(
      <OverviewEditContext.Provider value={kit.controller}>
        <EditableCell edit={replicas} display="3 / 3 ready" label="Replicas" />
      </OverviewEditContext.Provider>
    );
    expect(screen.getByText('8')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Revert Replicas' }));
    expect(kit.controller.revert).toHaveBeenCalledWith(replicas.path);
  });

  it('a locked value and a disabled controller open nothing and say why', () => {
    setup({ ...replicas, lockedReason: 'A selector cannot be changed after creation' });
    expect(screen.queryByRole('button', { name: 'Edit Replicas' })).toBeNull();
    expect(screen.getByText('3 / 3 ready').getAttribute('title')).toMatch(/selector/);
    cleanup();
    setup(replicas, { enabled: false, disabledReason: 'This cluster is read-only' });
    fireEvent.doubleClick(screen.getByText('3 / 3 ready'));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByText('3 / 3 ready').getAttribute('title')).toBe('This cluster is read-only');
  });

  it('works under StrictMode', () => {
    const { controller } = setup(replicas, undefined, true);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    const input = screen.getByRole('textbox', { name: 'Replicas' });
    fireEvent.change(input, { target: { value: '6' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(controller.set).toHaveBeenCalledTimes(1);
  });

  it('a choice can be left with Escape, without a change', () => {
    const paused: OverviewEdit = { path: ['spec', 'paused'], control: { type: 'bool' } };
    const { controller } = setup(paused);
    fireEvent.doubleClick(screen.getByRole('button', { name: 'Edit Replicas' }));
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Replicas' }), { key: 'Escape' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(controller.set).not.toHaveBeenCalled();
  });

  it('says the current value to assistive technology without replacing the name', () => {
    setup(replicas);
    const button = screen.getByRole('button', { name: 'Edit Replicas' });
    expect(button.getAttribute('aria-description')).toBe('3');
  });
});
