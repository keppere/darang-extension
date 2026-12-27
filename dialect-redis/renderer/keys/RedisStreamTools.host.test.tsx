// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RedisStreamOverview } from '@ext/dialect-redis/shared/redisStreams';
import { streamFormSpec } from './RedisStreamDialogs';

const b64 = (value: string) => Buffer.from(value).toString('base64');
const bytes = (value: string) => ({ bytes: b64(value), display: value, isUtf8: true });

const infoMock = vi.fn();
const consumersMock = vi.fn();
const pendingMock = vi.fn();
const actionMock = vi.fn();
const openTailMock = vi.fn();
const closeTailMock = vi.fn((_c: string, _s: string) => Promise.resolve());
const confirmMock = vi.fn(() => Promise.resolve(true));

interface FakePort {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  acks: unknown[];
  closed: boolean;
}
const ports = new Map<string, FakePort>();

vi.mock('../redisStreams.api', () => ({
  redisStreamsApi: {
    info: (...a: unknown[]) => infoMock(...a),
    consumers: (...a: unknown[]) => consumersMock(...a),
    pending: (...a: unknown[]) => pendingMock(...a),
    action: (...a: unknown[]) => actionMock(...a),
    openTail: (...a: unknown[]) => openTailMock(...a),
    closeTail: (c: string, s: string) => closeTailMock(c, s)
  },
  claimStreamTailPort: (requestId: string) => {
    const fake: FakePort = { onmessage: null, acks: [], closed: false };
    ports.set(requestId, fake);
    const port = {
      get onmessage() {
        return fake.onmessage;
      },
      set onmessage(fn: FakePort['onmessage']) {
        fake.onmessage = fn;
      },
      postMessage: (data: unknown) => fake.acks.push(data),
      start() {},
      close() {
        fake.closed = true;
      }
    };
    return Promise.resolve({ port, streamId: `tail-${requestId}` });
  }
}));

vi.mock('@host/renderer/dialogs', () => ({
  hostDialogs: { confirm: () => confirmMock(), prompt: vi.fn() }
}));

const { RedisStreamTools } = await import('./RedisStreamTools');

const overview: RedisStreamOverview = {
  info: {
    length: '3',
    groups: '1',
    lastGeneratedId: '3-0',
    firstEntryId: '1-0',
    lastEntryId: '3-0',
    maxDeletedEntryId: null,
    entriesAdded: '3',
    radixTreeKeys: '1'
  },
  groups: [
    {
      name: bytes('workers'),
      consumers: '1',
      pending: '2',
      lastDeliveredId: '2-0',
      entriesRead: '2',
      lag: '1'
    }
  ]
};

const target = { connectionId: 'c1', database: 0, key: b64('orders') };

function renderTools(editable = true, onEntriesChanged = vi.fn()) {
  render(
    <StrictMode>
      <RedisStreamTools
        target={target}
        editable={editable}
        entries={<div data-testid="entries">entries</div>}
        onEntriesChanged={onEntriesChanged}
      />
    </StrictMode>
  );
  return onEntriesChanged;
}

beforeEach(() => {
  ports.clear();
  infoMock.mockReset().mockResolvedValue(overview);
  consumersMock
    .mockReset()
    .mockResolvedValue([{ name: bytes('alice'), pending: '2', idleMs: '90000', inactiveMs: null }]);
  pendingMock.mockReset().mockResolvedValue({
    total: '2',
    minId: '1-0',
    maxId: '2-0',
    consumers: [{ name: bytes('alice'), pending: '2' }],
    entries: [
      { id: '1-0', consumer: bytes('alice'), idleMs: '5000', deliveries: '1' },
      { id: '2-0', consumer: bytes('alice'), idleMs: '4000', deliveries: '3' }
    ],
    nextAfter: null
  });
  actionMock.mockReset().mockResolvedValue({ count: '1' });
  openTailMock
    .mockReset()
    .mockImplementation((_t: unknown, requestId: string) =>
      Promise.resolve({ streamId: `tail-${requestId}` })
    );
  closeTailMock.mockClear();
  confirmMock.mockClear();
});

afterEach(cleanup);

describe('RedisStreamTools', () => {
  it('shows the entries first and the stream info', async () => {
    renderTools();
    expect(screen.getByTestId('entries')).toBeTruthy();
    expect((await screen.findByTestId('redis-stream-info')).textContent).toContain('3-0');
  });

  it('lists groups and their consumers, and deletes a group after confirming', async () => {
    renderTools();
    fireEvent.click(await screen.findByRole('radio', { name: 'Groups' }));
    expect((await screen.findByTestId('redis-stream-group-name')).textContent).toBe('workers');
    fireEvent.click(screen.getByRole('button', { name: /Consumers/ }));
    expect((await screen.findByTestId('redis-stream-consumer')).textContent).toContain('alice');
    expect(screen.getByTestId('redis-stream-consumer').textContent).toContain('90 s');

    fireEvent.click(screen.getByTestId('redis-stream-group-delete'));
    await waitFor(() =>
      expect(actionMock).toHaveBeenCalledWith(target, {
        kind: 'groupDestroy',
        group: b64('workers')
      })
    );
    expect(confirmMock).toHaveBeenCalled();
    expect((await screen.findByTestId('redis-stream-notice')).textContent).toBe('Group deleted.');
    fireEvent.click(screen.getByRole('radio', { name: 'Live tail' }));
    expect(screen.queryByTestId('redis-stream-notice')).toBeNull();
    expect(infoMock.mock.calls.length).toBeGreaterThan(1);
  });

  it('acknowledges the selected pending entries', async () => {
    renderTools();
    fireEvent.click(await screen.findByRole('radio', { name: 'Groups' }));
    fireEvent.click(await screen.findByTestId('redis-stream-group-pending-open'));
    expect(await screen.findAllByTestId('redis-stream-pending-row')).toHaveLength(2);
    expect(pendingMock).toHaveBeenCalledWith(target, { group: b64('workers'), count: 100 });
    expect(screen.getByTestId('redis-stream-pending-summary').textContent).toContain(
      '2 entries pending'
    );
    fireEvent.click(screen.getByLabelText('Select 2-0'));
    fireEvent.click(screen.getByTestId('redis-stream-ack'));
    await waitFor(() =>
      expect(actionMock).toHaveBeenCalledWith(target, {
        kind: 'ack',
        group: b64('workers'),
        ids: ['2-0']
      })
    );
    expect((await screen.findByTestId('redis-stream-notice')).textContent).toBe(
      'Acknowledged 1 entry.'
    );
  });

  it('trims through its form and reloads the entries', async () => {
    const onEntriesChanged = renderTools();
    fireEvent.click(await screen.findByTestId('redis-stream-trim'));
    fireEvent.change(screen.getByTestId('redis-stream-field-threshold'), {
      target: { value: '2' }
    });
    fireEvent.click(screen.getByTestId('redis-stream-form-submit'));
    await waitFor(() =>
      expect(actionMock).toHaveBeenCalledWith(target, {
        kind: 'trim',
        strategy: 'maxlen',
        threshold: '2',
        approximate: true
      })
    );
    await waitFor(() => expect(onEntriesChanged).toHaveBeenCalled());
    expect(screen.queryByTestId('redis-stream-form')).toBeNull();
  });

  it('hides every write on a read-only connection', async () => {
    renderTools(false);
    await screen.findByTestId('redis-stream-info');
    expect(screen.queryByTestId('redis-stream-trim')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Groups' }));
    await screen.findByTestId('redis-stream-group-name');
    expect(screen.queryByTestId('redis-stream-new-group')).toBeNull();
    expect(screen.queryByTestId('redis-stream-group-delete')).toBeNull();
  });

  it('tails new entries newest first, acks each batch, and closes the tail on stop and unmount', async () => {
    renderTools();
    fireEvent.click(await screen.findByRole('radio', { name: 'Live tail' }));
    fireEvent.click(screen.getByTestId('redis-stream-tail-start'));
    await waitFor(() =>
      expect(screen.getByTestId('redis-stream-tail-status').textContent).toContain('Watching')
    );
    const [requestId, port] = [...ports.entries()].at(-1)!;
    act(() => {
      port.onmessage?.({
        data: {
          kind: 'batch',
          seq: 1,
          dropped: 0,
          items: [
            { id: '4-0', fields: [{ field: bytes('a'), value: bytes('1') }], receivedAt: 1 },
            { id: '5-0', fields: [{ field: bytes('b'), value: bytes('2') }], receivedAt: 2 }
          ]
        }
      } as MessageEvent<unknown>);
    });
    const rows = screen.getAllByTestId('redis-stream-tail-row');
    expect(rows.map(r => r.textContent)).toEqual(['5-0b=2', '4-0a=1']);
    expect(port.acks).toEqual([{ kind: 'ack', seq: 1 }]);

    fireEvent.click(screen.getByTestId('redis-stream-tail-stop'));
    expect(port.closed).toBe(true);
    expect(closeTailMock).toHaveBeenCalledWith('c1', `tail-${requestId}`);
    expect(openTailMock).toHaveBeenCalledWith(target, requestId, '$');
  });
});

describe('streamFormSpec', () => {
  it('builds a new group from text names and refuses a bad start id', () => {
    const spec = streamFormSpec('groupCreate');
    expect(spec.build({ group: 'g', id: '0', mkstream: 'true' })).toEqual({
      kind: 'groupCreate',
      group: b64('g'),
      id: '0',
      mkstream: true
    });
    expect(spec.build({ group: '', id: 'x', mkstream: '' })).toEqual({
      group: 'A group needs a name.',
      id: 'Use $, 0 or an entry id such as 1700000000000-0.'
    });
  });

  it('builds claims with the selected ids and idle seconds as milliseconds', () => {
    expect(
      streamFormSpec('claim', { group: b64('g'), ids: ['1-0'] }).build({
        consumer: 'bob',
        idle: '30'
      })
    ).toEqual({
      kind: 'claim',
      group: b64('g'),
      consumer: b64('bob'),
      minIdleMs: 30_000,
      ids: ['1-0']
    });
    expect(
      streamFormSpec('autoclaim', { group: b64('g') }).build({
        consumer: 'bob',
        idle: '1',
        count: '5000'
      })
    ).toEqual({ count: 'From 1 to 1000.' });
  });

  it('builds MINID trims and refuses a MAXLEN that is not a count', () => {
    expect(
      streamFormSpec('trim').build({ strategy: 'minid', threshold: '9-0', approximate: 'false' })
    ).toEqual({ kind: 'trim', strategy: 'minid', threshold: '9-0', approximate: false });
    expect(
      streamFormSpec('trim').build({ strategy: 'maxlen', threshold: '9-0', approximate: 'true' })
    ).toEqual({
      threshold: 'A whole number of entries.'
    });
  });
});
