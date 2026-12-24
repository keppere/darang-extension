import { describe, expect, it } from 'vitest';
import { assessMongoRisk, mongoRunQuestion } from './mongoRisk';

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
