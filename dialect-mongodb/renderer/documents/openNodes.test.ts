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

  it('opens only the first level of what comes after the first megabyte, however much is added', () => {
    const list = Array.from({ length: 30 }, () => sized(90_000));
    const depths = openDepths(list);
    expect(depths.slice(0, 11)).toEqual(Array.from({ length: 11 }, () => Infinity));
    expect(new Set(depths.slice(11))).toEqual(new Set([0]));
    expect(openDepths([...list, ...list]).slice(0, 30)).toEqual(depths);
  });
});
