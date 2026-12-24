import {
  BSON,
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
    serverSession: { txnNumber: 0 },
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

  const noServer = () =>
    Object.assign(Object.create(MongoServerSelectionError.prototype) as Error, {
      errorLabelSet: new Set<string>()
    });

  it('is a failure when no server was found, unless an earlier try was sent', async () => {
    const { scope, session } = setup();
    expect(await kindsOf(saveSteps(scope, [fails(noServer())], false))).toEqual(['failed']);
    const secondTry = step(() => {
      session.serverSession.txnNumber++;
      return Promise.reject(noServer());
    });
    expect(await kindsOf(saveSteps(scope, [secondTry], false))).toEqual(['unknown']);
  });

  it('trusts a refusal, but not a server that broke off or is no longer the primary', async () => {
    const error = (code: number, ...errorLabels: string[]) =>
      new MongoServerError({ message: 'x', code, errorLabels });
    const { scope } = setup();
    const steps = [
      fails(error(11000)),
      fails(error(11600, 'RetryableWriteError')),
      fails(error(11601)),
      fails(error(10107, 'RetryableWriteError')),
      fails(error(10107, 'RetryableWriteError', 'NoWritesPerformed')),
      saves()
    ];
    expect(await kindsOf(saveSteps(scope, steps, false))).toEqual([
      'failed',
      'unknown',
      'unknown',
      'unknown',
      'failed',
      'done'
    ]);
  });

  it('refuses what the driver cannot write, and goes on with the rest', async () => {
    const { scope } = setup();
    const steps = [fails(new BSON.BSONError('null byte')), saves()];
    expect(await kindsOf(saveSteps(scope, steps, false))).toEqual(['refused', 'done']);
  });

  it('keeps what is known when it is stopped halfway', async () => {
    const { scope, stop } = setup();
    const stopping = step(async () => {
      stop();
      return 1;
    });
    const unmatched = step(async () => 0);
    const steps = [unmatched, stopping, saves(), saves()];
    expect(await kindsOf(saveSteps(scope, steps, false))).toEqual([
      'conflict',
      'done',
      'notSaved',
      'notSaved'
    ]);
    expect(steps[2].send).not.toHaveBeenCalled();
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

  it('is a failure only when the server says that it undid the commit', async () => {
    const answer = (code: number, ...errorLabels: string[]) =>
      setup(() => Promise.reject(new MongoServerError({ message: 'x', code, errorLabels }))).scope;
    const undone = answer(251, 'TransientTransactionError');
    expect(await kindsOf(saveSteps(undone, [saves()], true))).toEqual(['failed']);
    expect(await kindsOf(saveSteps(answer(11601), [saves()], true))).toEqual(['unknown']);
  });

  it('undoes everything when it is stopped before the commit', async () => {
    const { scope, session, stop } = setup();
    const last = step(async () => {
      stop();
      return 1;
    });
    expect(await kindsOf(saveSteps(scope, [saves(), last], true))).toEqual([
      'notSaved',
      'notSaved'
    ]);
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
