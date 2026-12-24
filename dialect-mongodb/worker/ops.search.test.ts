import { describe, expect, it } from 'vitest';
import { MongoServerError } from 'mongodb';
import { mongoError, type MongoErrorCode } from '@ext/dialect-mongodb/shared/mongoErrors';
import type { MongoAdapter } from './MongoAdapter';
import { mongoSearchOps } from './ops.search';

const { signal } = new AbortController();
const target = { database: 'd', collection: 'c', index: 'i' };

/** An adapter whose runs end in this error. */
const failing = (err: Error) =>
  ({ isReadOnly: false, runStoppable: () => Promise.reject(err) }) as unknown as MongoAdapter;

/** An adapter whose server answers every command with this error. */
const refusing = (err: Error) =>
  ({
    isReadOnly: false,
    runStoppable: (work: (client: unknown, run: unknown) => Promise<unknown>) =>
      work({ db: () => ({ command: () => Promise.reject(err) }) }, { options: () => ({}) })
  }) as unknown as MongoAdapter;

describe('a change of the search indexes', () => {
  it.each<MongoErrorCode>(['MONGO_STOPPED', 'MONGO_STOP_UNCONFIRMED'])(
    'is not called failed after %s: the search process may have it',
    async code => {
      const adapter = failing(mongoError(code, 'Stopped.'));
      expect(
        await mongoSearchOps['mongo.dropSearchIndex'].run(adapter, target, { signal })
      ).toEqual({
        kind: 'unknown',
        message: 'Stopped. The index may or may not have been dropped.'
      });
    }
  );

  it('tells a refusal from an answer that leaves it open', async () => {
    const drop = (code: number) =>
      mongoSearchOps['mongo.dropSearchIndex'].run(
        refusing(new MongoServerError({ message: 'No.', code })),
        target,
        { signal }
      );
    expect(await drop(27)).toEqual({ kind: 'failed', message: 'No.' });
    // The time limit.
    expect(await drop(50)).toMatchObject({ kind: 'unknown' });
  });

  it('does not make an outcome of a connection that is not there', async () => {
    const adapter = failing(new Error('Not connected'));
    const drop = mongoSearchOps['mongo.dropSearchIndex'].run(adapter, target, { signal });
    await expect(drop).rejects.toThrow('Not connected');
  });
});
