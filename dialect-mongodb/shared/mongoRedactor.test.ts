import { describe, expect, it } from 'vitest';
import { MONGO_REDACTED, redactMongoQuery } from './mongoRedactor';

const SECRET = 's3cret-Pa55';

describe('redactMongoQuery', () => {
  it.each([
    `db.createUser({ user: "bob", pwd: "${SECRET}", roles: [] })`,
    `db.createUser({ "user": "bob", "pwd": '${SECRET}' })`,
    `db.updateUser("bob", { pwd: "${SECRET}" })`,
    `db.changeUserPassword("bob", "${SECRET}")`,
    `db.auth("bob", "${SECRET}")`,
    `db.auth({ user: "bob", pwd: "${SECRET}" })`,
    `db.getSiblingDB("admin").auth("bob", "${SECRET}")`,
    `db.runCommand({ createUser: "bob", pwd: "${SECRET}", roles: [] })`,
    `db.adminCommand({ updateUser: "bob", pwd: "${SECRET}" })`,
    `db.runCommand({ saslStart: 1, mechanism: "PLAIN", payload: BinData(0, "${SECRET}") })`,
    `db.runCommand({ saslContinue: 1, conversationId: 1, payload: "${SECRET}" })`,
    `db.runCommand({ authenticate: 1, user: "bob", nonce: "a", key: "${SECRET}" })`,
    `db.adminCommand({ setParameter: 1, ldapQueryPassword: "${SECRET}" })`,
    `db.runCommand({ "create\\u0055ser": "bob", pwd: "${SECRET}" })`,
    `db.runCommand({ explain: { createUser: "bob", pwd: "${SECRET}" } })`,
    // Not valid syntax, so nothing says which text is the password.
    `db.createUser({ user: "bob", pwd: "${SECRET}", `,
    `db.createUser({ user: "bob", pwd: "${SECRET}`,
    `use admin\ndb.createUser({ user: "bob", pwd: '${SECRET}' })`,
    `db.createUser({ user: "bob", pwd: \`${SECRET}\` })`,
    // An apostrophe in a comment is no string.
    `// it's\ndb.auth("bob", "s'${SECRET}") (`,
    `/* don't */ db.createUser({ user: "bob", pwd: "it's ${SECRET}" }) (`,
    `db.auth(bob, ${SECRET}`,
    // The secret is written where a variable gets it.
    `const p = "${SECRET}"; db.createUser({ user: "bob", pwd: p })`,
    `const pwd = "${SECRET}"; db.createUser({ user: "bob", pwd })`,
    `const login = { user: "bob", pwd: "${SECRET}" }; db.createUser(login)`,
    `const login = { pwd: "${SECRET}" }; db.runCommand({ createUser: "bob", ...login })`,
    `// db.auth("bob", "${SECRET}")\ndb.orders.find()`,
    `db.adminCommand({ addShard: "rs/${SECRET}:27018" })`,
    `sh.addShard("rs/${SECRET}:27018")`,
    `mongodb://bob:a/${SECRET}@db.example.com/shop`,
    `mongodb://db.example.com/?tls=true&tlsCertificateKeyFilePassword=${SECRET}&appName=x`,
    `mongodb://db.example.com/?proxyPassword=${SECRET}`,
    `mongodb://db.example.com/?authMechanismProperties=AWS_SESSION_TOKEN:${SECRET}`,
    `mongodb://bob:${SECRET}@db.example.com/shop`,
    `// mongodb+srv://bob:${SECRET}@x.example.net\ndb.orders.find()`
  ])('hides the credential in %s', query => {
    const redacted = redactMongoQuery(query);
    expect(redacted).not.toContain(SECRET);
    expect(redacted).toContain(MONGO_REDACTED);
  });

  it('keeps the server and the other options of a URI', () => {
    expect(
      redactMongoQuery('mongodb://bob:a/b@h1:1,h2:2/shop?tls=true&proxyPassword=x&appName=y')
    ).toBe(
      `mongodb://${MONGO_REDACTED}@h1:1,h2:2/shop?tls=true&proxyPassword=${MONGO_REDACTED}&appName=y`
    );
  });

  it('reads a statement of a hundred thousand values', () => {
    const values = '1,'.repeat(200_000);
    const query = `db.auth.insertOne({ v: [${values}] })`;
    expect(redactMongoQuery(query)).toBe(query);
    const users = `{ createUser: "b", pwd: "${SECRET}" },`.repeat(10_000);
    expect(redactMongoQuery(`f([${users}])`)).not.toContain(SECRET);
  });

  it('keeps the rest of the statement', () => {
    expect(
      redactMongoQuery(`db.createUser({ user: "bob", pwd: "${SECRET}", roles: ["read"] });`)
    ).toBe(`db.createUser({ user: "bob", pwd: "${MONGO_REDACTED}", roles: ["read"] });`);
  });

  it.each([
    'db.orders.find({ key: "a", password: { $exists: true } }).sort({ at: -1 })',
    'db.orders.aggregate([{ $match: { status: "paid" } }]) // comment',
    'db.orders.find({'
  ])('leaves %s as it is', query => {
    expect(redactMongoQuery(query)).toBe(query);
  });
});
