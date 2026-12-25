import { describe, expect, it, vi } from 'vitest';
import type { HttpRowsRequest } from '../shared/blocks/rows.types';
import type { HttpReplyTable } from '../shared/replyTable';
import type { HttpReply } from '../shared/send.types';
import type { FinalOutcome } from './exchange';
import type { RequestRunner, ShownRequest } from './requestRunner';
import { createWidgetRows } from './widgetRows';

const REQUEST: HttpRowsRequest = {
  sendId: 's1',
  environmentId: 'e1',
  requestId: 'r1',
  request: { method: 'GET', url: '{{baseUrl}}/items', params: [], headers: [] },
  collectionVariables: [],
  path: '$.items',
  maxRows: 2
};

const SHOWN: ShownRequest = {
  method: 'GET',
  url: 'https://api.test/items',
  origin: 'https://api.test',
  headers: [],
  secrets: [],
  goesToKnownOrigin: true
};

const reply = (over: Partial<HttpReply> = {}): FinalOutcome => ({
  kind: 'reply',
  reply: {
    replyId: 'b1',
    status: 200,
    statusText: 'OK',
    httpVersion: '1.1',
    headers: [],
    hops: [],
    timings: { total: 5 },
    body: { size: 10, isText: true },
    ...over
  }
});

const TABLE: HttpReplyTable = {
  ok: true,
  lists: [],
  listCount: 1,
  path: '$.items',
  columns: ['a'],
  rows: [['1'], ['2'], ['3']],
  rowCount: 3,
  columnCount: 1
};

function widgetRows(shown: Partial<ShownRequest> = {}, outcome: FinalOutcome = reply()) {
  const sendUnattended = vi.fn<RequestRunner['sendUnattended']>(async (_sending, { approve }) =>
    (await approve({ ...SHOWN, ...shown })) ? outcome : { kind: 'cancelled' }
  );
  const engine = { call: vi.fn(async () => TABLE as never), discard: vi.fn() };
  return { sendUnattended, engine, ...createWidgetRows({ runner: { sendUnattended }, engine }) };
}

describe('createWidgetRows', () => {
  it('reads the list, keeps no more rows than asked for, and lets go of the reply', async () => {
    const { read, engine, sendUnattended } = widgetRows();
    expect(await read(REQUEST)).toMatchObject({
      kind: 'reply',
      status: 200,
      table: { rows: [['1'], ['2']], rowCount: 3 }
    });
    expect(engine.call).toHaveBeenCalledWith('read-table', { replyId: 'b1', path: '$.items' });
    expect(engine.discard).toHaveBeenCalledWith(['b1']);
    expect(sendUnattended.mock.calls[0][1].isRecorded).toBe(false);
  });

  it.each([
    [{ method: 'POST' }, 'changes-data'],
    [{ method: 'OPTIONS' }, 'changes-data'],
    [{ headers: [{ name: 'X-HTTP-Method-Override', value: 'DELETE' }] }, 'changes-data'],
    [{ goesToKnownOrigin: false }, 'unknown-address'],
    [{ method: 'delete', goesToKnownOrigin: false }, 'changes-data']
  ])('refuses %j', async (shown, reason) => {
    const { read, engine } = widgetRows(shown);
    expect(await read(REQUEST)).toEqual({ kind: 'refused', reason });
    expect(engine.call).not.toHaveBeenCalled();
  });

  it('reads with GET and HEAD, in any spelling', async () => {
    for (const method of ['GET', 'head']) {
      expect((await widgetRows({ method }).read(REQUEST)).kind).toBe('reply');
    }
  });

  it('says when a question stopped it', async () => {
    const { read } = widgetRows({}, { kind: 'cancelled' });
    expect(await read(REQUEST)).toEqual({ kind: 'refused', reason: 'has-question' });
  });

  it('takes no rows from an error page or half a reply', async () => {
    for (const over of [
      { status: 500 },
      { body: { size: 9, isText: true, problem: { kind: 'too-large' as const, limit: 5 } } }
    ]) {
      const { read, engine } = widgetRows({}, reply(over));
      expect(await read(REQUEST)).toMatchObject({ kind: 'reply', table: undefined });
      expect(engine.call).not.toHaveBeenCalled();
      expect(engine.discard).toHaveBeenCalledWith(['b1']);
    }
  });

  it('lets go of the reply when its table cannot be read', async () => {
    const { read, engine } = widgetRows();
    engine.call.mockRejectedValueOnce(new Error('gone'));
    await expect(read(REQUEST)).rejects.toThrow('gone');
    expect(engine.discard).toHaveBeenCalledWith(['b1']);
  });

  it.each(['cancel', 'cancelAll'] as const)('stops with %s', async how => {
    const { read, sendUnattended, ...rows } = widgetRows();
    sendUnattended.mockImplementationOnce(
      (_sending, { signal }) =>
        new Promise(resolve =>
          signal.addEventListener('abort', () => resolve({ kind: 'cancelled' }))
        )
    );
    const outcome = read(REQUEST);
    if (how === 'cancel') rows.cancel('s1');
    else rows.cancelAll();
    expect(await outcome).toEqual({ kind: 'cancelled' });
  });
});
