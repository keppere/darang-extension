import { expect, it } from 'vitest';
import { newObjectId } from './newObjectId';

it('starts with the time and is another one each time', () => {
  const now = Date.UTC(2026, 0, 1);
  const id = newObjectId(now);
  const hex = expect.stringMatching(/^6955b900[0-9a-f]{16}$/);
  expect(id).toMatchObject({ kind: 'objectId', hex });
  expect(newObjectId(now)).not.toEqual(id);
});
