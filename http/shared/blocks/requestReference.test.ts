import { expect, it } from 'vitest';
import { listPathIn, referenceIn, withListPath, withReference } from './requestReference';

it('reads ids, and nothing that is not one', () => {
  expect(referenceIn({ collectionId: 'c', requestId: '', environmentId: 7 })).toEqual({
    collectionId: 'c',
    requestId: undefined,
    environmentId: undefined
  });
  expect(listPathIn({ path: '$.a' })).toBe('$.a');
  expect(listPathIn({})).toBeUndefined();
});

it('keeps what a newer version saved beside them', () => {
  const config = { collectionId: 'c', environmentId: 'e', later: [1], path: '$.a' };
  const changed = withReference(config, { collectionId: 'c2', requestId: 'r' });
  expect(changed).toEqual({
    collectionId: 'c2',
    requestId: 'r',
    environmentId: 'e',
    later: [1],
    path: '$.a'
  });
  expect(withReference(config, { ...referenceIn(config), environmentId: undefined })).toEqual({
    collectionId: 'c',
    later: [1],
    path: '$.a'
  });
  expect(withListPath(config, undefined)).not.toHaveProperty('path');
});
