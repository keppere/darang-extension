import { describe, expect, it } from 'vitest';
import { scrollScale } from './scrollScale';

describe('scrollScale', () => {
  it('leaves an ordinary list as it is', () => {
    const scale = scrollScale(50_000, 400);
    expect(scale).toMatchObject({ height: 50_000, maxTop: 49_600 });
    expect(scale.topOf(1234)).toBe(1234);
    expect(scrollScale(100, 400)).toMatchObject({ height: 100, maxTop: 0 });
  });

  it('reaches both ends of a list that is taller than an element can be', () => {
    const scale = scrollScale(1_800_000_000, 400);
    expect(scale.height).toBe(15_000_000);
    expect(scale.topOf(0)).toBe(0);
    expect(scale.topOf(scale.height - 400)).toBeCloseTo(scale.maxTop, 3);
    expect(scale.topOf(scale.scrollTopOf(900_000_000))).toBeCloseTo(900_000_000, 3);
  });
});
