// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const databasesOf = vi.hoisted(() => vi.fn());
vi.mock('@renderer/bridge/api', () => ({
  api: { schema: { databases: (id: string) => databasesOf(id) } },
  invoke: (p: Promise<unknown>) => p
}));
vi.mock('@renderer/bridge/query.api', () => ({ queryApi: {} }));
vi.mock('@renderer/queries/schema.queries', () => ({ loadSchemaTables: vi.fn() }));

const { useConnectionsStore } = await import('@renderer/store/connections.store');
const { DatasourceOption } = await import('./DatasourceOption');

const configs = [
  { id: 'c1', name: 'Shop', dialect: 'postgresql' as const, database: 'shop' },
  { id: 'c2', name: 'Files', dialect: 'sqlite' as const, database: '/tmp/files.db' },
  { id: 'c3', name: 'Many', dialect: 'mysql' as const, database: undefined }
];
const onChange = vi.fn();

function Host({ connectionId = '', database = '' }) {
  const [source, setSource] = useState({ connectionId, database });
  return (
    <DatasourceOption
      {...source}
      configs={configs}
      onChange={next => {
        onChange(next);
        setSource(next);
      }}
    />
  );
}

const box = (name: string) => screen.getByRole('combobox', { name });
const settle = () => act(async () => undefined);

async function pick(name: string, option: string) {
  fireEvent.click(box(name));
  fireEvent.click(screen.getByRole('button', { name: option }));
  await settle();
}

beforeEach(() => {
  vi.clearAllMocks();
  databasesOf.mockImplementation(async (id: string) =>
    id === 'c1' ? ['postgres', 'shop'] : id === 'c2' ? ['main'] : ['a', 'b']
  );
  const connected = { status: 'connected' };
  useConnectionsStore.setState({
    configs: configs as never,
    states: { c1: connected, c2: connected, c3: connected } as never
  });
});
afterEach(cleanup);

describe('DatasourceOption', () => {
  it('shows the connection and database in use, and offers nothing to inherit', async () => {
    render(<Host connectionId="c1" database="shop" />);
    await settle();
    expect(box('Connection').textContent).toContain('Shop');
    expect(box('Database').textContent).toContain('shop');

    fireEvent.click(box('Connection'));
    expect(screen.queryByText(/inherit/i)).toBeNull();
  });

  it('asks for a connection when there is none, or when it was deleted', () => {
    const { rerender } = render(<Host key="none" />);
    expect(box('Connection').textContent).toContain('Choose a connection');

    rerender(<Host key="deleted" connectionId="gone" database="shop" />);
    expect(box('Connection').textContent).toContain('Choose a connection');
    expect(screen.getByText(/no longer exists/)).toBeTruthy();
    expect(databasesOf).not.toHaveBeenCalled();
  });

  it('changes nothing by being shown, and names the database an empty one stands for', async () => {
    render(
      <StrictMode>
        <Host connectionId="c1" />
      </StrictMode>
    );
    await settle();
    expect(box('Database').textContent).toContain('Connection default (shop)');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('preselects the database of a connection the user picks, under StrictMode too', async () => {
    render(
      <StrictMode>
        <Host />
      </StrictMode>
    );
    await pick('Connection', 'Shop');
    expect(onChange).toHaveBeenLastCalledWith({ connectionId: 'c1', database: 'shop' });
    await pick('Connection', 'Files');
    expect(onChange).toHaveBeenLastCalledWith({ connectionId: 'c2', database: 'main' });
    await pick('Connection', 'Many');
    expect(onChange).toHaveBeenLastCalledWith({ connectionId: 'c3', database: '' });
  });

  it('ignores the list of a connection the user has already left', async () => {
    let resolveSlow!: (databases: string[]) => void;
    databasesOf.mockReturnValueOnce(new Promise(resolve => (resolveSlow = resolve)));
    render(<Host />);
    await pick('Connection', 'Shop');
    await pick('Connection', 'Files');
    resolveSlow(['postgres', 'shop']);
    await settle();
    expect(onChange).toHaveBeenLastCalledWith({ connectionId: 'c2', database: 'main' });
    expect(box('Database').textContent).toContain('main');
  });
});
