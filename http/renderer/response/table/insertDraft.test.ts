import { expect, it } from 'vitest';
import { EMPTY_DRAFT, insertReducer, type InsertAction } from './insertDraft';

const after = (...actions: InsertAction[]) => actions.reduce(insertReducer, EMPTY_DRAFT);

const CHOSEN: InsertAction[] = [
  { type: 'connection', connectionId: 'c' },
  { type: 'database', database: 'd' },
  { type: 'table', table: 't' },
  { type: 'mapping', mapping: ['a'] },
  { type: 'masked', masked: 'null' }
];

it('forgets what was chosen in a place when another is chosen', () => {
  const chosen = after(...CHOSEN);
  expect(chosen).toMatchObject({ connectionId: 'c', database: 'd', table: 't', mapping: ['a'] });
  expect(insertReducer(chosen, { type: 'table', table: 'u' }).mapping).toBeUndefined();
  expect(insertReducer(chosen, { type: 'database', database: 'e' }).table).toBeUndefined();
  expect(insertReducer(chosen, { type: 'connection', connectionId: 'x' })).toEqual({
    connectionId: 'x',
    masked: 'null',
    phase: { kind: 'choosing' }
  });
});

it('changes nothing while the rows are inserted', () => {
  const inserting = { ...EMPTY_DRAFT, table: 't', phase: { kind: 'inserting' as const } };
  expect(insertReducer(inserting, { type: 'masked', masked: 'null' })).toBe(inserting);
  expect(insertReducer(inserting, { type: 'mapping', mapping: [] })).toBe(inserting);
});

it('takes a failure away with the next choice', () => {
  const failed = after(...CHOSEN, { type: 'phase', phase: { kind: 'choosing', error: 'No' } });
  expect(insertReducer(failed, { type: 'mapping', mapping: ['b'] }).phase).toEqual({
    kind: 'choosing'
  });
});
