import { describe, expect, it } from 'vitest';
import { NO_RULES, type MongoValidationRules } from '@ext/dialect-mongodb/shared/validationOps';
import { draftOf, isDraftChanged, readDraft } from './validationState';
import { checkText, failingText, partialText, settingsText } from './validationText';

const RULES: MongoValidationRules = {
  validatorEjson: '{"status":{"$in":["open"]}}',
  level: 'moderate',
  action: 'warn'
};

describe('a draft', () => {
  it('starts as the rules on the server, with nothing to save', () => {
    for (const rules of [RULES, NO_RULES]) {
      const draft = draftOf(rules);
      expect(readDraft(draft)).toEqual({ ok: true, rules });
      expect(isDraftChanged(draft)).toBe(false);
    }
    expect(draftOf(RULES).text).toBe('{ status: { $in: ["open"] } }');
  });

  it('is changed by other rules, not by another way to write them', () => {
    const draft = draftOf(RULES);
    expect(isDraftChanged({ ...draft, text: "{\n  status: { '$in': ['open'] }\n}" })).toBe(false);
    expect(isDraftChanged({ ...draft, text: '{ status: 1 }' })).toBe(true);
    expect(isDraftChanged({ ...draft, level: 'strict' })).toBe(true);
    expect(isDraftChanged({ ...draft, text: '{ status: ' })).toBe(true);
    // Without rules the level means nothing.
    expect(isDraftChanged({ ...draftOf(NO_RULES), level: 'off' })).toBe(false);
  });

  it('removes the rules when it is blank', () => {
    expect(readDraft({ ...draftOf(RULES), text: ' \n' })).toEqual({ ok: true, rules: NO_RULES });
  });

  it('is refused with JavaScript in it, unless that was there and nobody touched it', () => {
    const foreign = { ...RULES, validatorEjson: '{"mapReduce":{"$numberInt":"1"}}' };
    const draft = draftOf(foreign);
    expect(readDraft({ ...draft, level: 'strict' })).toEqual({
      ok: true,
      rules: { ...foreign, level: 'strict' }
    });
    expect(readDraft({ ...draft, text: '{ mapReduce: 2 }' })).toMatchObject({
      ok: false,
      refusal: expect.stringContaining('JavaScript')
    });
  });
});

describe('words', () => {
  const test = { checked: 1200, failing: 0, first: [], total: 1200 };

  it('say how many documents break the rules', () => {
    expect(checkText(test)).toBe('All 1,200 documents meet the rules.');
    expect(checkText({ ...test, failing: 12 })).toBe('12 of 1,200 documents break the rules.');
    expect(checkText({ ...test, checked: 1, failing: 1 })).toBe(
      '1 of 1 document breaks the rules.'
    );
    expect(checkText({ ...test, checked: 1 })).toBe('The only document meets the rules.');
    expect(checkText({ ...test, checked: 0, total: 0 })).toBe('There are no documents to check.');
  });

  it('say so when not all were checked', () => {
    const partial = { ...test, total: 2_400_000, endedBy: 'time' } as const;
    expect(checkText({ ...partial, failing: 3 })).toBe(
      '3 of the first 1,200 documents of about 2.4 M break the rules.'
    );
    expect(checkText(partial)).toMatch(/^None of the first/);
    expect(checkText({ ...partial, checked: 0 })).toMatch(/^No document could be checked/);
    expect(partialText(partial)).toMatch(/30 seconds/);
    expect(partialText({ ...partial, endedBy: 'count' })).toMatch(/1,000,000/);
    expect(partialText(test)).toBeUndefined();
  });

  it('say what then happens to such documents', () => {
    const after = (level: 'strict' | 'moderate' | 'off', action: 'error' | 'warn') =>
      failingText({ level, action });
    expect(after('strict', 'error')).toMatch(/is refused/);
    expect(after('strict', 'warn')).toMatch(/is accepted/);
    expect(after('moderate', 'error')).toMatch(/skips them/);
    expect(after('off', 'error')).toMatch(/Nothing is checked/);
    expect(settingsText('off', 'error')).not.toMatch(/refused/);
  });
});
