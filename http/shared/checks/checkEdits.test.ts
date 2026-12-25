import { expect, it } from 'vitest';
import { newCheck, withKind, type CheckKind } from './checkEdits';

const KINDS: CheckKind[] = ['status', 'time', 'header', 'body'];

it('gives a check of another kind its own fields, and keeps its id and whether it is on', () => {
  const off = { ...newCheck('a'), enabled: false };
  for (const kind of KINDS) {
    expect(withKind(off, kind)).toMatchObject({ id: 'a', enabled: false, kind });
  }
  expect(withKind(withKind(off, 'body'), 'time')).not.toHaveProperty('path');
});

it('leaves a check that is of the kind already as it is', () => {
  const check = { ...newCheck('a'), expected: '404' };
  expect(withKind(check, 'status')).toBe(check);
});
