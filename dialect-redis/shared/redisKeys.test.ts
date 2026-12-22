import { describe, expect, it } from 'vitest';
import { createKeyDeduper } from './redisKeys';

const key = (bytes: string) => ({ bytes, display: bytes, isUtf8: true });

describe('createKeyDeduper', () => {
  it('drops a key already seen, by its bytes', () => {
    const dedupe = createKeyDeduper();
    expect(dedupe.isNew(key('YQ=='))).toBe(true);
    expect(dedupe.isNew({ ...key('YQ=='), display: 'other' })).toBe(false);
  });

  it('remembers at most its cap, then lets keys through', () => {
    const dedupe = createKeyDeduper(2);
    dedupe.isNew(key('a'));
    dedupe.isNew(key('b'));
    expect(dedupe.isNew(key('c'))).toBe(true);
    expect(dedupe.isNew(key('c'))).toBe(true);
    expect(dedupe.size).toBe(2);
  });
});
