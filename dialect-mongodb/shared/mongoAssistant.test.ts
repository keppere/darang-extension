import { describe, expect, it } from 'vitest';
import type { QueryResult } from '@shared/types/query.types';
import { mongoReadResults, mongoSampleQuery, refuseMongoRead } from './mongoAssistant';
import { MONGO_REDACTED } from './mongoRedactor';
import { parseMongoScript } from './mongoScript';
import { checkMongoReadOnlyQuery } from './mongoReadOnly';

const HASH = 'aGFzaA';
const CREDENTIALS = `{ "SCRAM-SHA-256": { iterationCount: 15000, storedKey: "${HASH}", serverKey: "${HASH}" } }`;

function result(rows: Record<string, unknown>[]): QueryResult {
  const fields = Object.keys(rows[0] ?? {}).map(name => ({ name, type: 'string', nullable: true }));
  return { rows, fields, rowCount: rows.length, executionTimeMs: 1, sql: '' } as QueryResult;
}

const seen = (query: string, ...results: QueryResult[]) =>
  JSON.stringify(mongoReadResults(query, results));

describe('mongoSampleQuery', () => {
  it.each(['orders', 'my orders', 'a"b', 'x").drop(); db.y("', 'line\nbreak', '\\'])(
    'keeps the name %j a name',
    name => {
      const query = mongoSampleQuery(name, 5);
      const parsed = parseMongoScript(query);
      expect(parsed.ok && parsed.statements.map(({ command }) => command)).toMatchObject([
        { kind: 'find', collection: name }
      ]);
      expect(checkMongoReadOnlyQuery(query).allowed).toBe(true);
    }
  );
});

describe('refuseMongoRead', () => {
  it.each([
    'db.orders.find({ status: "paid" }).sort({ at: -1 }).limit(5)',
    'db.orders.aggregate([{ $group: { _id: "$status", n: { $sum: 1 } } }])',
    'db.runCommand({ collStats: "orders" })',
    'db.getCollection("system.users").find({ user: "bob" })',
    'db.getCollection("system.users").find({}, { user: 1, roles: 1 })'
  ])('lets %s run', query => {
    expect(refuseMongoRead(query)).toBeUndefined();
  });

  it.each([
    'db.orders.find(); db.orders.find()',
    'db.orders.find(',
    'db.orders.drop()',
    'db.orders.find({ $where: "sleep(1000)" })',
    'db.orders.aggregate([{ $changeStream: {} }])',
    'db.runCommand({ aggregate: "orders", pipeline: [{ $changeStream: {} }], cursor: {} })',
    'db.runCommand({ find: "oplog.rs", tailable: true, awaitData: true })',
    'db.runCommand({ hello: 1, topologyVersion: {}, maxAwaitTimeMS: NumberLong("60000") })'
  ])('refuses %s', query => {
    expect(refuseMongoRead(query)).toEqual(expect.stringMatching(/\S/));
  });

  // Each would give a password hash a new name, or find it out by asking.
  it.each([
    'db.getCollection("system.users").aggregate([{ $project: { x: "$credentials" } }])',
    'db.getCollection("system.users").find({}, { x: "$credentials.SCRAM-SHA-256.storedKey" })',
    'db.getCollection("system.users").find({}, { x: { $toString: "$credentials" } })',
    'db.getCollection("system.users").find({ "credentials.SCRAM-SHA-1.storedKey": { $gt: "a" } })',
    'db.getCollection("system.users").find({ $expr: { $gt: ["$credentials", 1] } })',
    'db.getCollection("system.users").find().sort({ "credentials.SCRAM-SHA-1.storedKey": 1 })',
    'db.getCollection("system.users").distinct("credentials")',
    'db.orders.aggregate([{ $lookup: { from: "system.users", pipeline: [], as: "u" } }])',
    'db.orders.aggregate([{ $unionWith: "system.users" }])',
    'db.runCommand({ find: "system.users", projection: { x: "$credentials" } })',
    'db.getCollection("oplog.rs").aggregate([{ $match: { ns: "admin.system.users" } }])',
    'db.runCommand({ usersInfo: 1, showCredentials: true })'
  ])('refuses to compute with password hashes: %s', query => {
    expect(refuseMongoRead(query)).toEqual(expect.stringMatching(/\S/));
  });
});

describe('mongoReadResults', () => {
  it('passes ordinary documents as they are', () => {
    const rows = [{ _id: 1, key: 'k', credentials: 'none' }];
    expect(mongoReadResults('db.orders.find()', [result(rows)])[0].rows).toEqual(rows);
  });

  it('masks the hashes of stored users', () => {
    const query = 'db.getCollection("system.users").find()';
    const [shown] = mongoReadResults(query, [result([{ user: 'bob', credentials: CREDENTIALS }])]);
    expect(shown.rows).toEqual([{ user: 'bob', credentials: MONGO_REDACTED }]);
  });

  it('masks them in the reply of usersInfo', () => {
    const rows = [{ field: 'users', value: `[{ user: "bob", credentials: ${CREDENTIALS} }]` }];
    expect(
      seen('db.runCommand({ usersInfo: 1, showCredentials: true })', result(rows))
    ).not.toContain(HASH);
  });

  it('shows nothing of a computed read of them, which a user may have run in a tab', () => {
    const query =
      'db.getCollection("system.users").aggregate([{ $project: { x: "$credentials" } }])';
    expect(seen(query, result([{ x: HASH }]))).not.toContain(HASH);
  });

  it('shows nothing when results cannot be matched to statements', () => {
    expect(seen('db.a.find(', result([{ x: HASH }]))).not.toContain(HASH);
    expect(seen('db.a.find()', result([{ x: HASH }]), result([{ x: HASH }]))).not.toContain(HASH);
  });

  it('keeps the values out of every other place of a masked result', () => {
    const query = 'db.getCollection("system.keys").find()';
    expect(seen(query, result([{ _id: 1, key: HASH }]))).not.toContain(HASH);
  });
});
