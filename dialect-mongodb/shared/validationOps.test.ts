import { describe, expect, it } from 'vitest';
import { readObjectText } from './mongoFilterText';
import { MONGO_REQUEST_PARSERS as parsers } from './ops';
import { NO_RULES, normalRules, sameRules, validatorRefusal } from './validationOps';

const target = { database: 'shop', collection: 'orders' };
const RULES = { validatorEjson: '{"a":1}', level: 'moderate', action: 'warn' } as const;

describe('rules', () => {
  it('are none without a validator or with an empty one, whatever else is set', () => {
    expect(normalRules({ level: 'off', action: 'warn' })).toEqual(NO_RULES);
    expect(normalRules({ ...RULES, validatorEjson: '{}' })).toEqual(NO_RULES);
    expect(normalRules(RULES)).toEqual(RULES);
  });

  it('are the same when validator, level and action are', () => {
    expect(sameRules(RULES, { ...RULES })).toBe(true);
    expect(sameRules(RULES, { ...RULES, level: 'strict' })).toBe(false);
    expect(sameRules(RULES, { ...RULES, validatorEjson: '{"a":2}' })).toBe(false);
    expect(sameRules(NO_RULES, { level: 'off', action: 'warn' })).toBe(true);
  });
});

describe('what cannot be sent', () => {
  it.each([
    ['{ $where: "1" }', true],
    ['{ $or: [{ $expr: { $function: {} } }] }', true],
    ['{ $expr: { $gt: ["$a", 1] } }', false],
    ['{ $jsonSchema: { required: ["$where"] } }', false]
  ])('%s: %s', (text, isRefused) => {
    const result = readObjectText(text);
    if (!result.ok || !result.object) throw new Error(text);
    expect(validatorRefusal(result.object) !== undefined).toBe(isRefused);
  });

  it('is anything but an object', () => {
    expect(validatorRefusal({ kind: 'null' })).toMatch(/object/);
  });
});

describe('request checks', () => {
  it('read a save and a check', () => {
    const save = { ...target, loaded: NO_RULES, rules: RULES };
    expect(parsers['mongo.setValidator']({ ...save, force: true })).toEqual(save);
    const check = { ...target, validatorEjson: '{}' };
    expect(parsers['mongo.testValidator'](check)).toEqual(check);
  });

  it.each([
    ['no rules it was loaded with', { rules: RULES }],
    ['an unknown level', { loaded: NO_RULES, rules: { ...RULES, level: 'loose' } }],
    ['an unknown action', { loaded: NO_RULES, rules: { ...RULES, action: 'drop' } }],
    ['a validator that is no text', { loaded: NO_RULES, rules: { ...RULES, validatorEjson: {} } }]
  ])('refuse a save with %s', (_what, change) => {
    const save = () => parsers['mongo.setValidator']({ ...target, ...change });
    expect(save).toThrow(/Invalid MongoDB request/);
  });

  it('refuse a check of nothing', () => {
    expect(() => parsers['mongo.testValidator'](target)).toThrow(/validatorEjson/);
  });
});
