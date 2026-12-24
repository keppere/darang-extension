import {
  MongoBulkWriteError,
  MongoNetworkError,
  MongoServerError,
  MongoServerSelectionError,
  type BulkWriteResult
} from 'mongodb';
import { describe, expect, it } from 'vitest';
import { parseMongoScript, type MongoCommand } from '@ext/dialect-mongodb/shared/mongoScript';
import { UNKNOWN_WRITE } from './mongoWriteErrors';
import { PARTLY_WRITTEN, writeNote } from './mongoWriteNote';

function command(text: string): MongoCommand {
  const parsed = parseMongoScript(text);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return parsed.statements[0].command;
}

const INSERTS = command('db.a.insertMany([{}, {}, {}])');
const UPDATE_MANY = command('db.a.updateMany({ a: 1 }, { $inc: { n: 1 } })');
const UPDATE_ONE = command('db.a.updateOne({ a: 1 }, { $inc: { n: 1 } })');
const MIXED = command(
  'db.a.bulkWrite([{ insertOne: { document: {} } }, { deleteMany: { filter: { a: 1 } } }])'
);

const server = (code: number) => new MongoServerError({ message: 'refused', code });

function batchError(
  counts: Partial<BulkWriteResult>,
  refused: readonly { index: number; code: number }[],
  cause: object = {}
): MongoBulkWriteError {
  const result = {
    insertedCount: 0,
    modifiedCount: 0,
    deletedCount: 0,
    upsertedCount: 0,
    ...counts,
    getWriteErrors: () => refused,
    getWriteConcernError: () => undefined
  };
  return new MongoBulkWriteError(cause as Error, result as unknown as BulkWriteResult);
}

describe('writeNote', () => {
  const refusedSecond = [{ index: 1, code: 11000 }];

  it.each([
    [
      'what the server counted',
      INSERTS,
      batchError({ insertedCount: 1 }, refusedSecond),
      'Changes already made stay: 1 inserted.'
    ],
    [
      'nothing, when the server refused the first one',
      INSERTS,
      batchError({}, [{ index: 0, code: 11000 }]),
      'Nothing was written.'
    ],
    [
      'more than the count, when the refused one changes many',
      MIXED,
      batchError({ insertedCount: 1 }, refusedSecond),
      'Changes already made stay: 1 inserted, and possibly more.'
    ],
    [
      'an unknown outcome, when no answer came',
      INSERTS,
      batchError({}, [], new MongoNetworkError('closed')),
      UNKNOWN_WRITE
    ],
    ['a stop between two documents', UPDATE_MANY, server(11601), PARTLY_WRITTEN],
    ['a value that cannot be changed', UPDATE_MANY, server(14), PARTLY_WRITTEN],
    ['a lost answer', UPDATE_ONE, new MongoNetworkError('closed'), UNKNOWN_WRITE]
  ])('tells %s', (_what, ran, err, expected) => {
    expect(writeNote(ran, err, false)).toBe(expected);
  });

  it.each([
    ['a refused write of one document', UPDATE_ONE, server(14)],
    ['a login without the right', UPDATE_MANY, server(13)],
    [
      'a server that was never reached',
      UPDATE_ONE,
      new MongoServerSelectionError('no', {} as never)
    ],
    ['a read', command('db.a.find()'), new MongoNetworkError('closed')],
    ['a value that could not be sent', UPDATE_ONE, new Error('no BSON')]
  ])('says nothing about %s', (_what, ran, err) => {
    expect(writeNote(ran, err, false)).toBeUndefined();
  });
});
