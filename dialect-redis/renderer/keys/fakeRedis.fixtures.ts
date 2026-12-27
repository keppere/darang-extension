// A small Redis behind the extension's channels, for the tests that render the Keys tab.
import { vi } from 'vitest';
import type { RedisSaveKeyRequest } from '@ext/dialect-redis/shared/redisEdits';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';
import { detailsOf, keyOf } from './list/keyList.fixtures';

const decode = (bytes: string) => Buffer.from(bytes, 'base64').toString();

type FakeValue = string | Record<string, string>;

interface FakeRequest {
  key: string;
  keys: string[];
  match?: string;
}

export function fakeRedis(initial: Record<string, FakeValue>) {
  const keys = new Map(Object.entries(initial));
  const typeOf = (name: string) => {
    const value = keys.get(name);
    if (value === undefined) return 'none';
    if (name.startsWith('json:')) return REDIS_JSON_TYPE;
    return typeof value === 'string' ? 'string' : 'hash';
  };
  const facts = (name: string) =>
    detailsOf({ type: typeOf(name), preview: JSON.stringify(keys.get(name)) });
  const answers: Record<string, (req: FakeRequest) => unknown> = {
    'redis:module-features': () => ({ searchList: true, searchInfo: true, search: true }),
    'redis:scan-keys': ({ match }) => {
      const part = match?.replaceAll('*', '') ?? '';
      const found = [...keys.keys()].filter(name => name.includes(part));
      return { keys: found.map(keyOf), done: true, totalKeys: String(keys.size) };
    },
    'redis:key-details': req => req.keys.map(key => facts(decode(key))),
    'redis:key-info': ({ key }) => facts(decode(key)),
    'redis:read-value': ({ key }) => {
      const value = keys.get(decode(key)) ?? '';
      if (typeof value === 'string')
        return { type: 'string', value: keyOf(value), totalBytes: '1', truncated: false };
      const entries = Object.entries(value).map(([field, v]) => ({
        field: keyOf(field),
        value: keyOf(v)
      }));
      return { type: 'hash', entries, length: String(entries.length), nextCursor: null };
    },
    'redis:json-get': req => {
      const { key, path } = req as FakeRequest & { path: string };
      const document: unknown = JSON.parse(String(keys.get(decode(key))));
      if (path === '$') return { path, json: JSON.stringify([document]) };
      const found = Object.entries(document as object).filter(([name]) => path === `$.${name}`);
      return { path, json: JSON.stringify(found.map(([, value]) => value)) };
    },
    'redis:save-key': req => {
      const { key, newKey, edits } = req as unknown as RedisSaveKeyRequest;
      const name = decode(key);
      let value = keys.get(name) ?? '';
      for (const edit of edits) {
        if (edit.kind === 'string.set') value = decode(edit.value);
        if (edit.kind === 'hash.set' && typeof value !== 'string') {
          value = { ...value, [decode(edit.field)]: decode(edit.value) };
        }
      }
      keys.delete(name);
      keys.set(newKey === undefined ? name : decode(newKey), value);
      return { ok: true };
    },
    'redis:create-key': ({ key }) => keys.set(decode(key), 'new').size,
    'redis:delete-key': ({ key }) => keys.delete(decode(key))
  };
  const invoke = vi.fn((channel: string, req: unknown): Promise<unknown> => {
    const answer = answers[channel];
    return Promise.resolve().then(() => answer?.(req as FakeRequest));
  });
  const requests = (channel: string) =>
    invoke.mock.calls.filter(([name]) => name === channel).map(([, req]) => req);
  return { keys, invoke, requests };
}
