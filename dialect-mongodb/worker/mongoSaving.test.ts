import {
  MongoNetworkError,
  MongoServerError,
  MongoServerSelectionError,
  type ClientSession,
  type MongoClient
} from 'mongodb';
import { describe, expect, it, vi } from 'vitest';
import { mongoObject, mongoString } from '@ext/dialect-mongodb/shared/mongoValue';
import { mongoError } from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoRun } from './mongoRuns';
import { saveSteps, writeScope, type PlannedStep, type SaveStep } from './mongoSaving';

vi.mock('@host/worker/log', () => {
  const log = { child: () => log, warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { log };
});

const lost = () => new MongoNetworkError('socket closed');
const interrupted = () => mongoError('MONGO_STOPPED', 'Stopped.');

/** A server that answers what each step says, and whose document can always be read again. */
function setup(commit: () => Promise<void> = async () => {}) {
  const session = {
    startTransaction: vi.fn(),
    commitTransaction: vi.fn(commit),
    abortTransaction: vi.fn(async () => {})
  };
  // {"a":null}
  const found = Buffer.from([8, 0, 0, 0, 0x0a, 0x61, 0, 0]);
  const collection = { find: () => ({ toArray: async () => [found] }) };
  const client = { db: () => ({ collection: () => collection }) } as unknown as MongoClient;
  let isStopped = false;
  const run: MongoRun = {
    options: () => {
      if (isStopped) throw interrupted();
      return { session: session as unknown as ClientSession, comment: 'c', maxTimeMS: 1 };
    }
  };
  const stop = () => {
    isStopped = true;
  };
  return { scope: writeScope(client, run, { database: 'd', collection: 'c' }), session, stop };
}

function step(send: () => Promise<number>): PlannedStep & { send: ReturnType<typeof vi.fn> } {
  return {
    kind: 'write',
    keyFilter: mongoObject(),
    collation: mongoObject([['locale', mongoString('simple')]]),
    isDelete: false,
    send: vi.fn(send)
  };
}

const saves = () => step(async () => 1);
const fails = (err: Error) => step(() => Promise.reject(err));
const kindsOf = async (result: ReturnType<typeof saveSteps>) =>
  (await result).outcomes.map(({ kind }) => kind);

describe('saving one by one', () => {
  it('reports a lost answer as unknown, sends it only once and leaves the rest', async () => {
    const { scope } = setup();
    const steps = [saves(), fails(lost()), saves()];
    const { outcomes } = await saveSteps(scope, steps, false);
    expect(outcomes.map(({ kind }) => kind)).toEqual(['done', 'unknown', 'failed']);
    expect(steps[1].send).toHaveBeenCalledOnce();
    expect(steps[2].send).not.toHaveBeenCalled();
  });

  it('knows that nothing was sent when no server could be found', async () => {
    const { scope } = setup();
    const noServer = Object.assign(Object.create(MongoServerSelectionError.prototype) as Error, {
      errorLabelSet: new Set<string>()
    });
    expect(await kindsOf(saveSteps(scope, [fails(noServer)], false))).toEqual(['failed']);
  });

  it('tells a refusal by a server that is not the primary from an interrupted write', async () => {
    const error = (code: number) =>
      new MongoServerError({ message: 'x', code, errorLabels: ['RetryableWriteError'] });
    const { scope } = setup();
    const steps = [fails(error(10107)), fails(error(11600)), saves()];
    expect(await kindsOf(saveSteps(scope, steps, false))).toEqual(['failed', 'unknown', 'done']);
  });

  it('lets a Stop through', async () => {
    const { scope, stop } = setup();
    const stopping = step(async () => {
      stop();
      return 1;
    });
    await expect(saveSteps(scope, [stopping, saves()], false)).rejects.toMatchObject({
      code: 'MONGO_STOPPED'
    });
  });
});

describe('saving all or nothing', () => {
  const unchanged: SaveStep = { kind: 'decided', outcome: { kind: 'unchanged' } };

  it('is a plain failure when the answer is lost before the commit', async () => {
    const { scope, session } = setup();
    const steps = [saves(), fails(lost()), saves()];
    expect(await kindsOf(saveSteps(scope, steps, true))).toEqual([
      'notSaved',
      'failed',
      'notSaved'
    ]);
    expect(session.abortTransaction).toHaveBeenCalledOnce();
    expect(session.commitTransaction).not.toHaveBeenCalled();
  });

  it('is unknown for all of them when the answer to the commit is lost', async () => {
    const { scope } = setup(() => Promise.reject(lost()));
    expect(await kindsOf(saveSteps(scope, [saves(), unchanged, saves()], true))).toEqual([
      'unknown',
      'unchanged',
      'unknown'
    ]);
  });

  it('undoes everything when it is stopped before the commit', async () => {
    const { scope, session, stop } = setup();
    const last = step(async () => {
      stop();
      return 1;
    });
    await expect(saveSteps(scope, [saves(), last], true)).rejects.toMatchObject({
      code: 'MONGO_STOPPED'
    });
    expect(session.abortTransaction).toHaveBeenCalledOnce();
    expect(session.commitTransaction).not.toHaveBeenCalled();
  });

  it('starts no transaction when nothing is left to save', async () => {
    const { scope, session } = setup();
    expect(await kindsOf(saveSteps(scope, [unchanged], true))).toEqual(['unchanged']);
    const refused: SaveStep = { kind: 'decided', outcome: { kind: 'refused', reason: 'x' } };
    expect(await kindsOf(saveSteps(scope, [saves(), refused], true))).toEqual([
      'notSaved',
      'refused'
    ]);
    expect(session.startTransaction).not.toHaveBeenCalled();
  });
});
