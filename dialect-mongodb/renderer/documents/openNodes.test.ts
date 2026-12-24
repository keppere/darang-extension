import { describe, expect, it } from 'vitest';
import { mongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import type { ShownDocument } from '@ext/dialect-mongodb/shared/documentPage';
import { openDepths } from './openNodes';

const sized = (byteLength: number): ShownDocument => ({
  kind: 'document',
  value: mongoObject(),
  byteLength
});

describe('openDepths', () => {
  it('opens small documents whole and only the first level of a large one', () => {
    expect(openDepths([sized(500), sized(2_000_000)])).toEqual([Infinity, 0]);
  });

  it('opens only the first level when the small ones add up to a large page', () => {
    expect(new Set(openDepths(Array.from({ length: 30 }, () => sized(90_000))))).toEqual(
      new Set([0])
    );
  });
});
