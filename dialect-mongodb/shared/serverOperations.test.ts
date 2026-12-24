import { describe, expect, it } from 'vitest';
import { readEjsonObject } from './mongoEjson';
import {
  COMMAND_TEXT_MAX,
  isBackground,
  isRouterOperation,
  readOperation,
  readSlowOperation,
  type OperationsContext
} from './serverOperations';

const ON_MEMBER: OperationsContext = { isRouter: false, hasSeveralRouters: false };
const ON_ROUTER: OperationsContext = { isRouter: true, hasSeveralRouters: false };

const FIND = {
  opid: 4711,
  op: 'query',
  ns: 'shop.orders',
  desc: 'conn12',
  client: '10.0.0.9:51000',
  appName: 'web',
  effectiveUsers: [{ user: 'ada', db: 'admin' }],
  microsecs_running: 12_500_000,
  command: { find: 'orders', filter: { city: 'Delft' }, lsid: { id: 1 }, $db: 'shop' },
  planSummary: 'COLLSCAN'
};
/** Extended JSON wants the type of each number. */
const documentOf = (fields: object) =>
  readEjsonObject(
    JSON.stringify(fields, (_name, value: unknown) =>
      typeof value === 'number' ? { $numberInt: String(value) } : value
    )
  );
const operation = (fields: object = {}, context = ON_MEMBER) =>
  readOperation(documentOf({ ...FIND, ...fields }), context);
const slow = (fields: object = {}) =>
  readSlowOperation(documentOf({ ...FIND, millis: 120, user: 'ada@admin', ...fields }));

describe('a running operation', () => {
  it('says who does what for how long, without what the driver adds', () => {
    const read = operation();
    expect(read).toMatchObject({
      opId: '4711',
      owner: 'user',
      name: 'find',
      namespace: 'shop.orders',
      user: 'ada',
      application: 'web',
      client: '10.0.0.9:51000',
      durationMs: 12_500,
      planSummary: 'COLLSCAN',
      isWaitingForLock: false,
      isWrite: false
    });
    expect(read.text).toContain('Delft');
    expect(read.text).not.toMatch(/lsid|\$db/);
    expect(read.stopRefusal).toBeUndefined();
  });

  it('shows the query that a further batch goes on with', () => {
    const read = operation({
      op: 'getmore',
      command: { getMore: 99, collection: 'orders' },
      cursor: { originatingCommand: { find: 'orders', filter: { n: 1 } } }
    });
    expect(read.name).toBe('find');
    expect(read.text).toContain('n: 1');
  });

  it('tells waiting for a lock from waiting for its turn and from being stopped', () => {
    expect(operation({ waitingForLock: true })).toMatchObject({ isWaitingForLock: true });
    expect(operation({ currentQueue: { name: 'execution' } })).toMatchObject({ isQueued: true });
    expect(operation({ killPending: true })).toMatchObject({ isStopping: true });
  });

  it.each([
    ['an update', { op: 'update', command: { q: {}, u: { $set: { a: 1 } }, multi: true } }],
    ['an insert', { command: { insert: 'orders' } }],
    ['an aggregation with $out', { command: { aggregate: 'orders', pipeline: [{ $out: 'x' }] } }]
  ])('knows %s as a write', (_what, fields) => {
    expect(operation(fields).isWrite).toBe(true);
  });
});

describe('what may be stopped', () => {
  it.each([
    ['background work', { desc: 'TTLMonitor', command: {}, effectiveUsers: undefined }],
    ['another member', { effectiveUsers: [{ user: '__system', db: 'local' }] }],
    ['a driver that watches', { command: { hello: 1 } }],
    [
      'a member without sign-in',
      {
        effectiveUsers: undefined,
        clientMetadata: { driver: { name: 'MongoDB Internal Client' } }
      }
    ]
  ])('is not the work of the server: %s', (_what, fields) => {
    const read = operation(fields);
    expect(read).toMatchObject({ owner: 'server', stopRefusal: expect.any(String) });
    expect(isBackground(read)).toBe(true);
  });

  it("is not one of Darang's own runs, nor a further batch of one", () => {
    const comment = 'darang:run-1';
    const batch = {
      command: { getMore: 1 },
      cursor: { originatingCommand: { find: 'orders', comment } }
    };
    for (const fields of [{ command: { find: 'orders', comment } }, batch]) {
      expect(operation(fields)).toMatchObject({
        owner: 'darang',
        stopRefusal: expect.stringContaining('Darang')
      });
    }
  });

  it('is not an operation of a router when it could be another router', () => {
    const several = { isRouter: true, hasSeveralRouters: true };
    expect(operation({}, several).stopRefusal).toContain('several routers');
    expect(operation({ opid: 's1:4711' }, several).stopRefusal).toBeUndefined();
    expect(operation({}, ON_ROUTER).stopRefusal).toBeUndefined();
  });

  it('knows an operation of a shard by its id', () => {
    expect(isRouterOperation('4711', true)).toBe(true);
    expect(isRouterOperation('s1:4711', true)).toBe(false);
    expect(isRouterOperation('4711', false)).toBe(false);
  });

  it('keeps an index build in sight, since somebody waits for it', () => {
    const read = operation({ desc: 'IndexBuildsCoordinator', msg: 'Index Build: 3/10' });
    expect(isBackground(read)).toBe(false);
    expect(read.progress).toBe('Index Build: 3/10');
  });
});

describe('credentials', () => {
  const createUser = { createUser: 'bob', pwd: 'hunter2', roles: [] };
  const commands: [string, object][] = [
    ['in a command', createUser],
    ['in a command that the server recorded as text', { $truncated: JSON.stringify(createUser) }],
    ['in an address', { copydb: 1, from: 'mongodb://bob:hunter2@db:27017' }]
  ];

  it.each(commands)('never show: %s', (_what, command) => {
    for (const { text } of [operation({ command }), slow({ command })]) {
      expect(text).toContain('[REDACTED]');
      expect(text).not.toContain('hunter2');
    }
  });

  it('never show when the end of a long command is cut off', () => {
    const command = { ...createUser, customData: { note: 'x'.repeat(2 * COMMAND_TEXT_MAX) } };
    const { text } = operation({ command });
    expect(text).not.toContain('hunter2');
    expect(text.length).toBeLessThanOrEqual(COMMAND_TEXT_MAX + 1);
  });
});

describe('a recorded operation', () => {
  it('says what it read for what it returned', () => {
    const read = slow({
      ts: { $date: { $numberLong: '1700000000000' } },
      keysExamined: 0,
      docsExamined: 5_000,
      nreturned: 3,
      hasSortStage: true,
      errName: 'Interrupted'
    });
    expect(read).toMatchObject({
      name: 'find',
      atMs: 1_700_000_000_000,
      durationMs: 120,
      documentsExamined: 5_000,
      returned: 3,
      isCollectionScan: true,
      sortsInMemory: true,
      user: 'ada@admin',
      error: 'Interrupted'
    });
  });

  it('is named by its type when it has only the parts of an update', () => {
    expect(slow({ op: 'update', command: { q: { a: 1 }, u: { $set: { a: 2 } } } }).name).toBe(
      'update'
    );
  });
});
