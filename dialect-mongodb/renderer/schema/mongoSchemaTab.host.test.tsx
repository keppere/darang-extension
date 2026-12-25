// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const connection = vi.hoisted(() => ({ status: 'connected' }));
vi.mock('@host/renderer/query', () => ({
  useHostConnectionStatuses: () => ({ c1: connection.status }),
  connectHostConnection: vi.fn(() => Promise.resolve({ status: 'connected' }))
}));
vi.mock('../mongo.api', () => ({ callMongo: vi.fn() }));

import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { createSchemaAnalyser } from '@ext/dialect-mongodb/shared/schemaAnalyser';
import type { MongoSchemaAnalysis } from '@ext/dialect-mongodb/shared/schemaOps';
import { callMongo } from '../mongo.api';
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
const fieldNames = () => screen.getAllByTestId('mongo-schema-field').map(row => row.dataset.path);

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
  await screen.findByTestId('mongo-schema-tree');
}

describe('the Schema tab', () => {
  it('shows the fields with what they were read from, and aborts the first of two mounts', async () => {
    await openTab();
    expect(fieldNames()).toEqual(['_id', 'status', 'address', 'address.city']);
    expect(screen.getByTestId('mongo-schema-source').textContent).toBe('From all 2 documents');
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

  it('closes and opens a field with the mouse and the keys', async () => {
    await openTab();
    fireEvent.click(screen.getAllByTestId('mongo-schema-toggle')[2]);
    expect(fieldNames()).not.toContain('address.city');
    fireEvent.click(screen.getByText('address'));
    fireEvent.keyDown(screen.getByRole('tree'), { key: 'ArrowRight' });
    expect(fieldNames()).toContain('address.city');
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
    await waitFor(() => expect(fieldNames()).toEqual(['total']));

    vi.mocked(callMongo).mockResolvedValue(ORDERS);
    const refresh = (database: string) =>
      act(async () => {
        const detail = { connectionId: 'c1', database };
        window.dispatchEvent(new CustomEvent('schema-changed', { detail }));
      });
    await refresh('archive');
    expect(fieldNames()).toEqual(['total']);
    await refresh('shop');
    await waitFor(() => expect(fieldNames()).toContain('status'));
  });

  it('stops, and runs again', async () => {
    vi.mocked(callMongo).mockReturnValue(new Promise(() => undefined));
    render(tab());
    fireEvent.click(await screen.findByTestId('mongo-schema-stop'));
    await screen.findByTestId('mongo-schema-stopped');
    expect(signals().every(signal => signal?.aborted)).toBe(true);
    vi.mocked(callMongo).mockResolvedValue(ORDERS);
    fireEvent.click(screen.getByTestId('mongo-schema-retry'));
    await screen.findByTestId('mongo-schema-tree');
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
    await screen.findByTestId('mongo-schema-tree');
    connection.status = 'disconnected';
    view.rerender(tab());
    expect(screen.getByTestId('mongo-schema-disconnected')).toBeTruthy();
    expect(fieldNames()).toContain('status');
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
