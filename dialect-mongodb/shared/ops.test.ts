import { describe, expect, it } from 'vitest';
import { parseChangesRequest } from './changes';
import { isMongoOpId, MONGO_REQUEST_PARSERS as parsers } from './ops';

const target = { database: 'shop', collection: 'orders' };

describe('request checks', () => {
  it('keeps what an op knows and drops the rest', () => {
    const req = { ...target, limit: 20, start: { kind: 'skip', skip: 40 }, extra: 1 };
    expect(parsers['mongo.findPage'](req)).toEqual({
      ...target,
      limit: 20,
      start: { kind: 'skip', skip: 40 }
    });
  });

  it.each([
    ['no collection', { database: 'shop', limit: 1 }],
    ['a name with a null character', { ...target, collection: 'a\0b', limit: 1 }],
    ['a filter that is not text', { ...target, limit: 1, filterEjson: { $where: '1' } }],
    ['no limit', target],
    ['a limit too high', { ...target, limit: 5_000 }],
    ['an unknown start', { ...target, limit: 1, start: { kind: 'before' } }],
    ['no index name', { ...target, limit: 1, start: { kind: 'skip', skip: 1, index: {} } }]
  ])('refuses a page request with %s', (_what, req) => {
    expect(() => parsers['mongo.findPage'](req)).toThrow(/Invalid MongoDB request/);
  });

  it('reads what to watch, for a collection or a whole database', () => {
    const req = { database: 'shop', kinds: ['insert', 'delete'], withDocuments: true };
    expect(parseChangesRequest({ ...req, extra: 1 })).toEqual(req);
    expect(parseChangesRequest({ ...req, collection: 'orders' })).toEqual({
      ...req,
      collection: 'orders'
    });
    for (const wrong of [{ kinds: ['drop'] }, { collection: '' }, { filterEjson: {} }]) {
      expect(() => parseChangesRequest({ ...req, ...wrong })).toThrow(/Invalid MongoDB request/);
    }
  });

  it('counts with the filter and the collation of the page', () => {
    const req = { ...target, filterEjson: '{}', collationEjson: '{"locale":"en"}' };
    expect(parsers['mongo.count'](req)).toEqual(req);
    expect(() => parsers['mongo.count']({ ...req, collationEjson: 1 })).toThrow(/collationEjson/);
  });

  it('reads both kinds of change', () => {
    const fields = { kind: 'fields', edits: [{ kind: 'unset', path: ['a', 0] }] };
    const replace = { kind: 'replace', documentEjson: '{}' };
    const edits = [fields, replace].map(change => ({ loadedEjson: '{}', change }));
    const req = { ...target, edits, allOrNothing: false };
    expect(parsers['mongo.applyEdits'](req)).toEqual(req);
  });

  it.each([
    ['a filter of its own', { kind: 'filter', filterEjson: '{}' }],
    ['a document without text', { kind: 'document' }]
  ])('refuses a delete with %s', (_what, deleteTarget) => {
    const req = { ...target, targets: [deleteTarget], allOrNothing: false };
    expect(() => parsers['mongo.deleteDocuments'](req)).toThrow(/Invalid MongoDB request/);
  });

  it.each([
    { kind: 'plain' },
    { kind: 'capped', sizeBytes: 4096, maxDocuments: 10 },
    { kind: 'timeseries', timeField: 'at', granularity: 'hours', expireAfterSeconds: 0 },
    { kind: 'view', source: 'orders', pipelineEjson: '[]' }
  ])('reads a collection to create: $kind', definition => {
    const parsed = parsers['mongo.createCollection']({ ...target, definition });
    expect(parsed).toEqual({ ...target, definition });
  });

  it.each([
    ['of no known kind', { kind: 'clustered' }],
    ['capped at nothing', { kind: 'capped', sizeBytes: 0 }],
    [
      'with a granularity it does not have',
      { kind: 'timeseries', timeField: 'a', granularity: 'd' }
    ]
  ])('refuses a collection %s', (_what, definition) => {
    const create = () => parsers['mongo.createCollection']({ ...target, definition });
    expect(create).toThrow(/Invalid MongoDB request/);
  });

  const index = {
    ...target,
    keys: [{ field: 'a', kind: 'asc' }],
    isUnique: false,
    isSparse: false,
    isHidden: false
  };

  it('reads an index to create', () => {
    expect(parsers['mongo.createIndex']({ ...index, name: 'x', extra: 1 })).toEqual({
      ...index,
      name: 'x'
    });
  });

  it.each([
    ['no keys', { keys: [] }],
    ['a key of no known kind', { keys: [{ field: 'a', kind: 'up' }] }],
    ['a time to live below 0', { expireAfterSeconds: -1 }]
  ])('refuses an index with %s', (_what, change) => {
    const create = () => parsers['mongo.createIndex']({ ...index, ...change });
    expect(create).toThrow(/Invalid MongoDB request/);
  });

  it('refuses the name that stands for every index', () => {
    const drop = () => parsers['mongo.dropIndex']({ ...target, index: '*' });
    expect(drop).toThrow(/Invalid MongoDB request/);
  });

  it('takes nothing for the topology, and a limited list of collections to measure', () => {
    expect(parsers['mongo.topology']({ command: 'shutdown' })).toEqual({});
    const measure = (count: number) =>
      parsers['mongo.shardData']({ collections: Array.from({ length: count }, () => target) });
    expect(measure(2)).toEqual({ collections: [target, target] });
    expect(() => measure(101)).toThrow(/at most 100/);
  });

  it('stops an operation by an id and nothing else', () => {
    const kill = (opId: unknown) => parsers['mongo.killOp']({ opId, op: 1 });
    expect(kill('4711')).toEqual({ opId: '4711' });
    expect(kill('shard1:-12')).toEqual({ opId: 'shard1:-12' });
    for (const bad of ['', 'all', '1.5', 'a:b:1', '1 ', 4711, { $gt: 0 }, undefined]) {
      expect(() => kill(bad)).toThrow(/Invalid MongoDB request/);
    }
  });

  it('sets the profiler of a database to a threshold, or turns it off', () => {
    const set = (slowMs?: unknown) => parsers['mongo.setProfiling']({ database: 'shop', slowMs });
    expect(set(20)).toEqual({ database: 'shop', slowMs: 20 });
    expect(set()).toEqual({ database: 'shop' });
    for (const bad of [-1, 1.5, 1e9, '20']) expect(() => set(bad)).toThrow(/slowMs/);
  });

  it('reads slow operations and the log in the ways it knows', () => {
    const slow = { database: 'shop', order: 'latest' };
    expect(parsers['mongo.slowOperations'](slow)).toEqual(slow);
    expect(() => parsers['mongo.slowOperations']({ ...slow, order: '$ts' })).toThrow(/order/);
    const log = { log: 'startupWarnings', onlyProblems: true };
    expect(parsers['mongo.serverLog'](log)).toEqual(log);
    expect(() => parsers['mongo.serverLog']({ ...log, log: '*' })).toThrow(/log/);
  });

  it('knows its ops by name only', () => {
    expect(isMongoOpId('mongo.count')).toBe(true);
    expect(isMongoOpId('constructor')).toBe(false);
  });
});

describe('pipeline requests', () => {
  const pipeline = { database: 'shop', collection: 'orders', pipelineEjson: '[]' };

  it('keep what belongs to them', () => {
    expect(parsers['mongo.previewPipeline']({ ...pipeline, isConfirmed: true })).toEqual(pipeline);
    const run = { ...pipeline, isConfirmed: false };
    expect(parsers['mongo.runPipeline']({ ...run, extra: 1 })).toEqual(run);
  });

  it('take no missing pipeline and no missing answer', () => {
    expect(() => parsers['mongo.previewPipeline']({ ...pipeline, pipelineEjson: 1 })).toThrow();
    expect(() => parsers['mongo.runPipeline'](pipeline)).toThrow(/isConfirmed/);
  });
});
