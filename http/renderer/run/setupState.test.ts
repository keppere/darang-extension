import { expect, it } from 'vitest';
import { choiceOf, INITIAL_SETUP, runSetupReducer } from './setupState';

it('leaves requests out and takes them in again', () => {
  const without = runSetupReducer(INITIAL_SETUP, {
    type: 'include',
    ids: ['a', 'b'],
    isIncluded: false
  });
  expect([...without.excludedIds]).toEqual(['a', 'b']);
  const back = runSetupReducer(without, { type: 'include', ids: ['a'], isIncluded: true });
  expect([...back.excludedIds]).toEqual(['b']);
});

it.each(['', '0', '1e3', '-1', '1.5', '99999999999'])('takes no %j for a count', iterations => {
  expect(choiceOf({ ...INITIAL_SETUP, iterations }, 1).problem).toContain('how many times');
});

it('has one iteration per row, whatever the field says', () => {
  const data = { dataId: 'd', name: 'a.csv', columns: ['a'], rowCount: 3, firstRows: [] };
  const { iterations, problem } = choiceOf({ ...INITIAL_SETUP, iterations: '', data }, 1);
  expect([iterations, problem]).toEqual([3, undefined]);
  expect(choiceOf({ ...INITIAL_SETUP, pause: 'x' }, 1).problem).toContain('pause');
  expect(choiceOf(INITIAL_SETUP, 0).problem).toContain('at least one');
});
