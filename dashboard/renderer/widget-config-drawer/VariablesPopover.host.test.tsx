// @vitest-environment happy-dom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DashboardVariable } from '@shared/types/query.types';

vi.mock('@renderer/bridge/api', () => ({
  api: { schema: { databases: async (id: string) => (id === 'c1' ? ['shop'] : ['main']) } },
  invoke: (p: Promise<unknown>) => p
}));
vi.mock('@renderer/bridge/query.api', () => ({ queryApi: {} }));
vi.mock('@renderer/queries/schema.queries', () => ({ loadSchemaTables: vi.fn() }));

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { VariablesPopover } = await import('./VariablesPopover');

const configs = [
  { id: 'c1', name: 'Shop', dialect: 'postgresql', database: 'shop' },
  { id: 'c2', name: 'Files', dialect: 'sqlite', database: '/tmp/files.db' }
];
let saved: DashboardVariable[] = [];

function Host() {
  const [variables, setVariables] = useState<DashboardVariable[]>([]);
  return (
    <VariablesPopover
      variables={variables}
      startingSource={{ connectionId: 'c1', database: 'shop' }}
      onSave={next => {
        saved = next;
        setVariables(next);
      }}
    />
  );
}

/** Press and release like a mouse: the press is what an open popover takes as a click outside it. */
async function click(element: Element) {
  fireEvent.mouseDown(element);
  await act(async () => {
    fireEvent.click(element);
  });
}
async function pick(current: RegExp, option: RegExp) {
  const box = screen.getAllByRole('combobox').find(el => current.test(el.textContent ?? ''));
  await click(box!);
  await click(screen.getByRole('button', { name: option }));
}

afterEach(cleanup);

describe('VariablesPopover', () => {
  it('a query variable starts on a real connection, and another can be picked', async () => {
    const connected = { status: 'connected' };
    useConnectionsStore.setState({
      configs: configs as never,
      states: { c1: connected, c2: connected } as never
    });
    render(<Host />);
    await click(screen.getByTitle('Dashboard variables'));
    await click(screen.getByRole('button', { name: 'Add' }));

    await pick(/Custom options/, /^Query/);
    expect(saved[0]).toMatchObject({ type: 'query', connectionId: 'c1', database: 'shop' });

    await pick(/Shop/, /Files/);
    expect(saved[0]).toMatchObject({ type: 'query', connectionId: 'c2' });

    await click(document.body);
    expect(screen.queryByText('Back')).toBeNull();
  });
});
