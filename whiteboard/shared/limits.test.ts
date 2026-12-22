import { describe, expect, it } from 'vitest';
import { WHITEBOARD_MAX_PUSH_BYTES, WHITEBOARD_WARN_BYTES } from './limits';

describe('whiteboard payload limits', () => {
  it('defines warn (1 MB) and push (1.8 MB) caps below D1 ceiling', () => {
    expect(WHITEBOARD_WARN_BYTES).toBe(1_000_000);
    expect(WHITEBOARD_MAX_PUSH_BYTES).toBe(1_800_000);
    expect(WHITEBOARD_MAX_PUSH_BYTES).toBeGreaterThan(WHITEBOARD_WARN_BYTES);
    expect(WHITEBOARD_MAX_PUSH_BYTES).toBeLessThan(2_000_000);
  });
});
