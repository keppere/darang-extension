// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  // The host's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const { readTable, files, database } = vi.hoisted(() => ({
  readTable: vi.fn(),
  files: { showSaveFileDialog: vi.fn(), writeLocalFile: vi.fn(async () => undefined) },
  database: {
    useImportConnections: vi.fn(),
    listImportDatabases: vi.fn(async () => ['shop']),
    listImportTables: vi.fn(async () => ['people', 'orders']),
    listImportColumns: vi.fn(),
    importRows: vi.fn()
  }
}));
vi.mock('../../http.api', () => ({ httpApi: { readTable } }));
vi.mock('@host/renderer/files', () => files);
vi.mock('@host/renderer/tableImport', () => database);
vi.mock('@host/renderer/grid', () => ({
  AbcGrid: (props: { fields: { name: string }[]; rows: Record<string, unknown>[] }) => (
    <div data-testid="grid">
      {[
        props.fields.map(({ name }) => name).join(),
        ...props.rows.map(row => props.fields.map(({ name }) => String(row[name])).join())
      ].join('|')}
    </div>
  )
}));

import { tableOf } from '@ext/http/shared/replyTable';
import { ReplyTable } from './ReplyTable';

const TEXT =
  '{"people":[{"id":9007199254740993,"name":"Ann"},{"id":2,"name":"••••","extra":[1]}],"tags":["a"],"none":[]}';
const column = (name: string, more = {}) => ({
  name,
  type: 'TEXT',
  nullable: true,
  isPrimaryKey: false,
  isAutoIncrement: false,
  ...more
});

async function show(text = TEXT) {
  readTable.mockImplementation(async (_id: string, path?: string) => tableOf(text, path));
  await act(async () => {
    render(
      <StrictMode>
        <ReplyTable replyId="r" />
      </StrictMode>
    );
  });
}

async function choose(label: string, option: string) {
  fireEvent.click(screen.getByRole('combobox', { name: label }));
  const choice = await screen.findByRole('option', { name: option });
  await act(async () => {
    fireEvent.pointerDown(choice);
    fireEvent.pointerUp(choice);
    fireEvent.click(choice);
  });
}
const insertButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /^Insert \d/ });
const openInsert = () =>
  act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Insert into a table…' }));
  });

beforeEach(() => {
  vi.clearAllMocks();
  database.useImportConnections.mockReturnValue([{ id: 'c', name: 'Shop', dialect: 'sqlite' }]);
  database.listImportColumns.mockResolvedValue([
    column('id', { isPrimaryKey: true }),
    column('name'),
    column('note', { nullable: false })
  ]);
});
afterEach(cleanup);

it('shows the first list as rows, and another one when it is chosen', async () => {
  await show();
  expect(screen.getByTestId('grid').textContent).toBe(
    'id,name,extra|9007199254740993,Ann,undefined|2,••••,[1]'
  );
  expect(screen.getByRole('note').textContent).toContain('Secrets are hidden');
  await choose('List to show', '$.tags (1 value)');
  expect(screen.getByTestId('grid').textContent).toBe('value|a');
  await choose('List to show', '$.none (0 values)');
  expect(screen.getByTestId('http-table').textContent).toContain('This list is empty.');
});

it('neither exports nor inserts one list while another one loads', async () => {
  await show();
  const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
  expect(button('Export').disabled).toBe(false);
  readTable.mockReturnValue(new Promise(() => {}));
  await choose('List to show', '$.tags (1 value)');
  expect(button('Export').disabled).toBe(true);
  expect(button('Insert into a table…').disabled).toBe(true);
});

it('forgets a connection that was closed', async () => {
  const [shop, other] = ['c', 'd'].map(id => ({ id, name: id, dialect: 'sqlite' }));
  database.useImportConnections.mockReturnValue([shop, other]);
  await show();
  await openInsert();
  await choose('Connection', 'c');
  expect(database.listImportDatabases).toHaveBeenCalledWith('c');
  database.useImportConnections.mockReturnValue([other, { ...shop, id: 'e', name: 'e' }]);
  await choose('Table', 'people');
  expect(screen.getByRole('combobox', { name: 'Connection' }).textContent).toContain(
    'Choose a connection'
  );
});

it('says why there is no table', async () => {
  await show('{"a":1}');
  expect(screen.getByTestId('http-table-refusal').textContent).toContain('no list');
});

it('exports the rows with every digit', async () => {
  files.showSaveFileDialog.mockResolvedValue('/tmp/people');
  await show();
  const save = async (format: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Export' }));
    fireEvent.click(await screen.findByText(format));
    await waitFor(() => expect(files.writeLocalFile).toHaveBeenCalled());
    const [, content] = files.writeLocalFile.mock.lastCall as unknown as [string, string];
    files.writeLocalFile.mockClear();
    return content;
  };
  expect(await save('CSV…')).toBe(
    '"id","name","extra"\n"9007199254740993","Ann",\n"2","••••","[1]"'
  );
  expect(files.showSaveFileDialog).toHaveBeenCalledWith(
    expect.objectContaining({ defaultPath: 'people.csv' })
  );
  expect(await save('JSON…')).toContain('{"id": 9007199254740993, "name": "Ann"}');
});

it('inserts into the chosen table, once it is said what to do with a hidden secret', async () => {
  database.importRows.mockResolvedValue({
    inserted: 1,
    total: 2,
    columns: [],
    errors: ['row 2: x']
  });
  await show();
  await openInsert();
  await choose('Table', 'people');
  expect(screen.getByRole('combobox', { name: 'Column for extra' }).textContent).toContain(
    'Not inserted'
  );
  expect(screen.getByTestId('http-insert-form').textContent).toContain('Nothing goes to note');
  expect(insertButton().disabled).toBe(true);
  await choose('What to do with hidden secrets', 'Insert NULL instead');
  await act(async () => {
    fireEvent.click(insertButton());
  });
  expect(database.importRows).toHaveBeenCalledWith(
    { connectionId: 'c', database: 'shop', table: 'people' },
    ['id', 'name'],
    [
      ['9007199254740993', 'Ann'],
      ['2', null]
    ]
  );
  const result = screen.getByTestId('http-insert-result').textContent;
  expect(result).toContain('1 of 2 rows inserted.');
  expect(result).toContain('row 2: x');
});

it('stays open when nothing was inserted: the user declined, or it failed', async () => {
  await show('[{"id":1}]');
  await openInsert();
  await choose('Table', 'people');
  database.importRows.mockResolvedValueOnce(undefined);
  await act(async () => {
    fireEvent.click(insertButton());
  });
  expect(insertButton().disabled).toBe(false);
  database.importRows.mockRejectedValueOnce(new Error('disk full'));
  await act(async () => {
    fireEvent.click(insertButton());
  });
  expect(screen.getByRole('alert').textContent).toBe('disk full');
});

it('says when no connection can take rows', async () => {
  database.useImportConnections.mockReturnValue([]);
  await show();
  await openInsert();
  expect(screen.getByTestId('http-insert-no-connection').textContent).toContain('Connect a SQLite');
});
