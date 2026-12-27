// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within
} from '@testing-library/react';

vi.hoisted(() => {
  // The grid's stores read the bridge when they load; nothing here calls it.
  const handler: ProxyHandler<() => void> = {
    get: (_target, name) => (name === 'then' ? undefined : new Proxy(() => undefined, handler)),
    apply: () => Promise.resolve(null)
  };
  Object.assign(window, { electron: new Proxy(() => undefined, handler) });
});

const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('@host/renderer/tabs', () => ({
  focusTab: vi.fn(),
  listTabs: vi.fn(() => []),
  openTab: vi.fn((kind: string) => `new ${kind}`)
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { createSchemaAnalyser } from '@ext/dialect-mongodb/shared/schemaAnalyser';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import { callMongo } from '../mongo.api';
import { useAskedFilter } from '../documents/askedFilters.store';
import { indexChanges } from '../indexes/indexChanges.store';
import { ForgetSchemasOnRefresh } from './ForgetSchemasOnRefresh';
import { MongoSchemaTab } from './MongoSchemaTab';
import { cachedSchema, forgetSchemas, rememberSchema } from './schemaCache';

const payload = { connectionId: 'c1', database: 'shop', collection: 'orders' };

function analysisOf(
  texts: string[],
  overrides: Partial<MongoSchemaAnalysis> = {}
): MongoSchemaAnalysis {
  const analyser = createSchemaAnalyser();
  for (const text of texts) {
    const result = readObjectText(text);
    if (result.ok && result.object) analyser.add([result.object]);
  }
  return {
    schema: analyser.schema(),
    examples: analyser.examples(),
    budget: 'full',
    source: 'first',
    hasValidator: false,
    ...overrides
  };
}

const ORDERS = analysisOf(['{ _id: 1, status: "open", address: { city: "Oslo" } }', '{ _id: 2 }']);

const signals = () => vi.mocked(callMongo).mock.calls.map(([, , , options]) => options?.signal);
const table = () => within(screen.getByTestId('mongo-schema-fields'));
const hasField = (name: string) => table().queryByText(name) !== null;

beforeEach(() => {
  vi.clearAllMocks();
  connection.status = 'connected';
  forgetSchemas({ connectionId: 'c1' });
  vi.mocked(callMongo).mockResolvedValue(ORDERS);
  // happy-dom lays nothing out, and a virtual list draws only what fits.
  for (const side of ['offsetHeight', 'offsetWidth', 'clientHeight', 'clientWidth'] as const) {
    vi.spyOn(HTMLElement.prototype, side, 'get').mockReturnValue(800);
  }
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const tab = () => (
  <StrictMode>
    <ForgetSchemasOnRefresh />
    <MongoSchemaTab tabId="t" isActive payload={payload} />
  </StrictMode>
);

async function openTab() {
  render(tab());
  await screen.findByTestId('mongo-schema-fields');
}

describe('the Schema tab', () => {
  it('shows the fields with what they were read from, and aborts the first of two mounts', async () => {
    await openTab();
    for (const name of ['_id', 'status', 'address', 'city']) expect(hasField(name)).toBe(true);
    expect(screen.getByTestId('mongo-schema-source').textContent).toBe(
      '4 fields · From all 2 documents'
    );
    expect(screen.getByText('"open"')).toBeTruthy();
    expect(screen.getAllByText('50%')).toHaveLength(2);
    expect(signals()).toHaveLength(2);
    expect(signals()[0]?.aborted).toBe(true);
    expect(vi.mocked(callMongo).mock.calls[1].slice(0, 3)).toEqual([
      'c1',
      'mongo.analyseSchema',
      { database: 'shop', collection: 'orders', budget: 'full' }
    ]);
  });

  it('closes and opens a field', async () => {
    await openTab();
    fireEvent.click(screen.getByRole('button', { name: 'Close address' }));
    expect(hasField('city')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Open address' }));
    expect(hasField('city')).toBe(true);
  });

  it('finds a field by its whole path, also in a closed one', async () => {
    await openTab();
    fireEvent.click(screen.getByRole('button', { name: 'Close address' }));
    fireEvent.change(screen.getByTestId('mongo-schema-filter'), { target: { value: 'city' } });
    expect(hasField('address.city')).toBe(true);
    expect(hasField('status')).toBe(false);
  });

  it('shows the details of a field, and opens the documents and a new index from there', async () => {
    vi.mocked(callMongo).mockImplementation((async (_id: string, op: string) =>
      op === 'mongo.listIndexes'
        ? { indexes: [{ name: 'by_city', keys: [{ field: 'address.city', direction: '1' }] }] }
        : ORDERS) as never);
    await openTab();
    fireEvent.doubleClick(table().getByText('city'));
    const details = within(screen.getByTestId('mongo-schema-details'));
    expect(details.getByText('100%. In 1 of 1.')).toBeTruthy();
    expect(await details.findByText('by_city: { "address.city": 1 }')).toBeTruthy();

    fireEvent.click(details.getByTestId('mongo-schema-filter-by'));
    const { result } = renderHook(() => useAskedFilter('new mongo-documents'));
    expect(result.current).toBe('{ "address.city": { $exists: true } }');
    fireEvent.click(details.getByTestId('mongo-schema-index-on'));
    expect(indexChanges('new mongo-indexes').list).toMatchObject([
      { kind: 'create', form: { keys: [{ field: 'address.city', kind: 'asc' }] } }
    ]);
  });

  it('uses the cached schema, but not one of the small budget', async () => {
    rememberSchema(payload, { ...ORDERS, budget: 'small' });
    await openTab();
    expect(callMongo).toHaveBeenCalled();
    cleanup();
    vi.mocked(callMongo).mockClear();
    await openTab();
    expect(callMongo).not.toHaveBeenCalled();
  });

  it('reads again on its own Refresh, and on one of the app that covers the collection', async () => {
    await openTab();
    vi.mocked(callMongo).mockResolvedValue(analysisOf(['{ total: 5 }']));
    fireEvent.click(screen.getByTestId('mongo-schema-refresh'));
    await waitFor(() => expect(hasField('total')).toBe(true));
    expect(hasField('status')).toBe(false);

    vi.mocked(callMongo).mockResolvedValue(ORDERS);
    const refresh = (database: string) =>
      act(async () => {
        const detail = { connectionId: 'c1', database };
        window.dispatchEvent(new CustomEvent('schema-changed', { detail }));
      });
    await refresh('archive');
    expect(hasField('total')).toBe(true);
    await refresh('shop');
    await waitFor(() => expect(hasField('status')).toBe(true));
  });

  it('stops, and runs again', async () => {
    vi.mocked(callMongo).mockReturnValue(new Promise(() => undefined));
    render(tab());
    fireEvent.click(await screen.findByTestId('mongo-schema-stop'));
    await screen.findByTestId('mongo-schema-stopped');
    expect(signals().every(signal => signal?.aborted)).toBe(true);
    vi.mocked(callMongo).mockResolvedValue(ORDERS);
    fireEvent.click(screen.getByTestId('mongo-schema-retry'));
    await screen.findByTestId('mongo-schema-fields');
  });

  it('shows why it failed', async () => {
    vi.mocked(callMongo).mockRejectedValue(new Error('not authorized on shop'));
    render(tab());
    const error = await screen.findByTestId('mongo-schema-error');
    expect(error.textContent).toContain('not authorized on shop');
  });

  it('says what limits the result', async () => {
    const schema = { ...ORDERS.schema, isTruncated: true };
    vi.mocked(callMongo).mockResolvedValue({
      ...ORDERS,
      schema,
      cutBy: 'time',
      hasValidator: true
    });
    await openTab();
    for (const notice of ['cut', 'truncated', 'validator']) {
      expect(screen.getByTestId(`mongo-schema-${notice}`)).toBeTruthy();
    }
  });

  it('says that an empty collection has no schema', async () => {
    vi.mocked(callMongo).mockResolvedValue(analysisOf([]));
    render(tab());
    expect((await screen.findByTestId('mongo-schema-empty')).textContent).toContain('no documents');
  });

  it('waits for the connection, and keeps what was read when it goes', async () => {
    connection.status = 'disconnected';
    const view = render(tab());
    expect(screen.getByTestId('mongo-schema-disconnected')).toBeTruthy();
    expect(callMongo).not.toHaveBeenCalled();
    connection.status = 'connected';
    view.rerender(tab());
    await screen.findByTestId('mongo-schema-fields');
    connection.status = 'disconnected';
    view.rerender(tab());
    expect(screen.getByTestId('mongo-schema-disconnected')).toBeTruthy();
    expect(hasField('status')).toBe(true);
  });
});

describe('the cache', () => {
  it('keeps a full schema when a small one comes late, and drops the oldest of too many', () => {
    rememberSchema(payload, ORDERS);
    rememberSchema(payload, { ...ORDERS, budget: 'small' });
    expect(cachedSchema(payload)?.budget).toBe('full');
    for (let at = 0; at < 100; at++) rememberSchema({ ...payload, collection: `c${at}` }, ORDERS);
    expect(cachedSchema(payload)).toBeUndefined();
    expect(cachedSchema({ ...payload, collection: 'c0' })).toBeDefined();
  });
});
