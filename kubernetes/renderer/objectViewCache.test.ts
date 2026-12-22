import { beforeEach, describe, expect, it } from 'vitest';
import type { KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';
import {
  forgetCachedObject,
  forgetCachedObjects,
  forgetViewState,
  objectCacheKey,
  readCachedObject,
  rememberEvents,
  rememberObject,
  resetObjectViewCache,
  saveCollapsed,
  saveScroll,
  savedCollapsed,
  savedScroll
} from './objectViewCache';

const ref = (name: string, namespace = 'default'): KubeObjectRef => ({
  group: 'apps',
  version: 'v1',
  resource: 'deployments',
  kind: 'Deployment',
  name,
  namespace
});
const events = { rows: [] } as unknown as KubeTableResult;

beforeEach(resetObjectViewCache);

describe('object cache', () => {
  it('keeps the last object and its events, per cluster and object', () => {
    const key = objectCacheKey('c1', ref('web'));
    expect(readCachedObject(key)).toBeUndefined();
    rememberObject(key, { spec: { replicas: 1 } });
    rememberEvents(key, events);
    rememberObject(key, { spec: { replicas: 2 } });
    expect(readCachedObject(key)).toEqual({ object: { spec: { replicas: 2 } }, events });
    expect(readCachedObject(objectCacheKey('c2', ref('web')))).toBeUndefined();
    expect(readCachedObject(objectCacheKey('c1', ref('web', 'other')))).toBeUndefined();
  });

  it('does not keep events of an object it does not have', () => {
    const key = objectCacheKey('c1', ref('web'));
    rememberEvents(key, events);
    expect(readCachedObject(key)).toBeUndefined();
  });

  it('forgets one object, and every object of a closed cluster', () => {
    const a = objectCacheKey('c1', ref('a'));
    const b = objectCacheKey('c1', ref('b'));
    const other = objectCacheKey('c10', ref('a'));
    for (const key of [a, b, other]) rememberObject(key, {});
    forgetCachedObject(a);
    expect(readCachedObject(a)).toBeUndefined();
    forgetCachedObjects('c1');
    expect(readCachedObject(b)).toBeUndefined();
    // c10 starts with c1 but is another cluster.
    expect(readCachedObject(other)).toBeDefined();
  });

  it('is bounded: the object used longest ago goes first', () => {
    const keys = Array.from({ length: 70 }, (_, i) => objectCacheKey('c1', ref(`o${i}`)));
    keys.forEach(key => rememberObject(key, {}));
    expect(readCachedObject(keys[0])).toBeUndefined();
    expect(readCachedObject(keys[69])).toBeDefined();
    // Using an object again keeps it.
    rememberObject(keys[10], { again: true });
    rememberObject(objectCacheKey('c1', ref('late')), {});
    expect(readCachedObject(keys[10])).toBeDefined();
    expect(readCachedObject(keys[6])).toBeUndefined();
  });
});

describe('where the person was in a tab', () => {
  it('remembers the scroll of each view and the folded groups, and forgets them with the tab', () => {
    expect(savedScroll('t1', 'overview')).toBe(0);
    expect(savedCollapsed('t1')).toEqual({});
    saveScroll('t1', 'overview', 240);
    saveScroll('t1', 'yaml', 10);
    saveCollapsed('t1', { env: true });
    expect(savedScroll('t1', 'overview')).toBe(240);
    expect(savedScroll('t1', 'yaml')).toBe(10);
    expect(savedCollapsed('t1')).toEqual({ env: true });
    expect(savedScroll('t2', 'overview')).toBe(0);
    forgetViewState('t1');
    expect(savedScroll('t1', 'overview')).toBe(0);
    expect(savedCollapsed('t1')).toEqual({});
  });
});
