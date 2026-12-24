import { describe, expect, it } from 'vitest';
import { assessMongoRisk, mongoReadOnlyVerdict, mongoRunQuestion } from './mongoRisk';

describe('mongoReadOnlyVerdict', () => {
  it.each([
    'db.orders.find({ total: { $gt: 5 } }).limit(5)',
    'db.orders.aggregate([{ $match: {} }]); db.orders.countDocuments({})'
  ])('lets %s run', text => {
    expect(mongoReadOnlyVerdict(text)).toEqual({ allowed: true });
  });

  it.each([
    'db.orders.insertOne({})',
    'db.orders.find(); db.orders.drop()',
    'db.orders.aggregate([{ $out: "x" }])',
    'db.orders.find({ $where: "1" })',
    'db.runCommand({ shutdown: 1 })',
    'db.orders.find(',
    '',
    '// only a comment'
  ])('refuses %j', text => {
    expect(mongoReadOnlyVerdict(text)).toMatchObject({
      allowed: false,
      reason: expect.stringMatching(/\S/)
    });
  });
});

describe('assessMongoRisk', () => {
  it.each([
    ['db.orders.find()', 'read'],
    ['db.orders.insertOne({ a: 1 })', 'write'],
    ['db.orders.drop()', 'destructive'],
    ['db.orders.find(); db.orders.deleteMany({})', 'destructive'],
    ['db.orders.', 'destructive']
  ])('%s is %s', (text, risk) => {
    expect(assessMongoRisk(text)).toBe(risk);
  });
});

describe('mongoRunQuestion', () => {
  it('names only the commands that need a yes, and why', () => {
    expect(mongoRunQuestion('db.a.find(); db.a.drop()')).toMatchObject({
      kinds: ['drop'],
      commands: ['db.a.drop()'],
      reasons: [expect.stringMatching(/\S/)]
    });
  });

  it('asks nothing for reads, or for text the worker refuses anyway', () => {
    expect(mongoRunQuestion('db.a.find()')).toBeUndefined();
    expect(mongoRunQuestion('db.a.drop(')).toBeUndefined();
  });

  it('shows no password', () => {
    const question = mongoRunQuestion(
      'db.runCommand({ createUser: "b", pwd: "s3cret", roles: [] })'
    );
    expect(question?.commands.join()).toContain('createUser');
    expect(question?.commands.join()).not.toContain('s3cret');
  });
});
