import { describe, expect, it } from 'vitest';
import type { HttpCollection, HttpRequestTemplate } from './collection.types';
import { parseCollection, serializeCollection } from './collectionDocument';
import { historyTemplate } from './historyTemplate';
import { prepareRequest } from './prepareRequest';
import { methodLabelOf, socketUrl, withSocketOfUrl } from './socketRequest';
import { writeCollectionJson } from './transfer/writeCollectionJson';
import { writeCurl } from './transfer/writeCurl';
import { createVariableScope } from './variables';

const request: HttpRequestTemplate = {
  method: 'POST',
  url: 'wss://example.com/live',
  params: [],
  headers: [],
  socket: { protocols: ['chat'], messages: [{ id: 'm', name: 'Hello', text: '{"a": 1}' }] }
};
const collection = (socket: unknown): HttpCollection => {
  const parsed = parseCollection(
    JSON.stringify({
      type: 'http-collection',
      version: 1,
      items: [{ kind: 'request', id: 'r', name: 'Live', request: { ...request, socket } }]
    })
  );
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.collection;
};
const socketOf = ({ items: [item] }: HttpCollection) =>
  item.kind === 'request' ? item.request.socket : undefined;

describe('a request for a WebSocket', () => {
  it('is kept in its collection', () => {
    const written = serializeCollection(collection(request.socket));
    const parsed = parseCollection(written);
    expect(parsed.ok && socketOf(parsed.collection)).toEqual(request.socket);
  });

  it('is read from a damaged one', () => {
    expect(socketOf(collection({ protocols: ['a', 3], messages: [{ text: {} }, 'x'] }))).toEqual({
      protocols: ['a'],
      messages: [{ id: expect.any(String), name: '', text: '{}' }]
    });
    expect(socketOf(collection('yes'))).toBeUndefined();
  });

  it('is prepared as a GET without a body, to the address behind ws: and wss:', () => {
    const scope = createVariableScope({});
    const body = { kind: 'json' as const, text: '{}' };
    const prepared = prepareRequest({ ...request, body }, scope);
    expect(prepared).toMatchObject({
      ok: true,
      request: {
        method: 'GET',
        origin: 'https://example.com',
        body: undefined,
        socket: { protocols: ['chat'] }
      }
    });
    expect(prepareRequest({ ...request, socket: undefined }, scope)).toMatchObject({
      problems: [{ kind: 'unsupported-scheme' }]
    });
    expect(prepareRequest({ ...request, socket: { protocols: ['a b'] } }, scope)).toMatchObject({
      problems: [{ kind: 'invalid-protocol' }]
    });
  });

  it('is kept in the history without its messages', () => {
    expect(historyTemplate(request).template.socket).toEqual({ protocols: ['chat'] });
  });

  it('is kept in the history without the body it does not send', () => {
    const { template } = historyTemplate({ ...request, body: { kind: 'text', text: 'x' } });
    expect(template.body).toBeUndefined();
  });

  it('is no command, and left out of an export with a note', () => {
    expect(writeCurl(request)).toMatchObject({ ok: false });
    const exported = writeCollectionJson(collection(request.socket));
    expect(exported.notes).toEqual([{ kind: 'sockets-omitted', count: 1 }]);
    expect(JSON.stringify(exported)).not.toContain('example.com');
  });

  it('comes from an address that starts with ws:, and has a label of its own', () => {
    const plain = { ...request, url: 'https://x', socket: undefined };
    expect(withSocketOfUrl({ url: 'ws://x' }, plain)).toEqual({ url: 'ws://x', socket: {} });
    expect(withSocketOfUrl({ url: 'http://x' }, plain)).toEqual({ url: 'http://x' });
    expect(withSocketOfUrl({ url: 'ws://x' }, request)).toEqual({ url: 'ws://x' });
    expect(withSocketOfUrl({ url: 'ws://x' }, plain, { protocols: ['a'] }).socket).toEqual({
      protocols: ['a']
    });
    // The user chose a method since.
    expect(withSocketOfUrl({ url: 'ws://x/2' }, { ...plain, url: 'ws://x' })).toEqual({
      url: 'ws://x/2'
    });
    expect(methodLabelOf(request)).toBe('WS');
    expect(methodLabelOf({ method: 'get' })).toBe('GET');
    expect(socketUrl('https://x/a')).toBe('wss://x/a');
  });
});
