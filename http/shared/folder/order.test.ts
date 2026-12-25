import { describe, expect, it } from 'vitest';
import { assignOrder, longestRising, type Sibling } from './order';
import { seeded } from './testing/randomCollection';

const written = (...orders: (number | undefined)[]): Sibling[] =>
  orders.map((order, position) => ({ order, position }));

describe('the order of files', () => {
  it('leaves room between new files', () => {
    expect(assignOrder([{}, {}, {}])).toEqual([1000, 2000, 3000]);
  });

  it('changes nothing where the order is right, with equal or missing numbers too', () => {
    expect(assignOrder(written(1, 5, 5, 9))).toEqual([1, 5, 5, 9]);
    expect(assignOrder(written(3, undefined, undefined))).toEqual([3, undefined, undefined]);
  });

  it('gives only a new or moved file a number', () => {
    const [a, b, c] = written(1000, 2000, 3000);
    expect(assignOrder([a, {}, b, c])).toEqual([1000, 1500, 2000, 3000]);
    expect(assignOrder([a, b, c, {}])).toEqual([1000, 2000, 3000, 4000]);
    expect(assignOrder([{}, a, b, c])).toEqual([0, 1000, 2000, 3000]);
    expect(assignOrder([c, a, b])).toEqual([0, 1000, 2000]);
  });

  it('spreads many files over one gap, and moves a neighbour only without room', () => {
    const [a, b] = written(1000, 2000);
    const many = assignOrder([a, ...Array.from({ length: 5000 }, () => ({})), b]);
    expect([many[0], many.at(-1)]).toEqual([1000, 2000]);
    const [c, d, e] = written(1, 1 + Number.EPSILON, 9);
    const orders = assignOrder([c, {}, d, e]);
    expect(orders).toEqual([1, expect.any(Number), expect.any(Number), 9]);
    expect(orders[2]).not.toBe(d.order);
  });

  it('goes by the names of files without a number, while those are in order', () => {
    const [a, b] = written(undefined, undefined);
    const named = (sibling: Sibling, path: string): Sibling => ({ ...sibling, path });
    expect(assignOrder([named(a, 'a'), named(b, 'b')])).toEqual([undefined, undefined]);
    expect(assignOrder([named(a, 'z'), named(b, 'b')])).toEqual([1000, undefined]);
  });

  it('starts anew where the numbers would get too large to read', () => {
    const [first] = written(-1e12);
    expect(assignOrder([{}, first])).toEqual([1000, 2000]);
    const [last] = written(1e12);
    expect(assignOrder([last, {}])).toEqual([1000, 2000]);
  });

  it('always rises, with files without a number at the end only', () => {
    const random = seeded(3);
    for (let round = 0; round < 500; round++) {
      const files = written(
        ...Array.from({ length: 8 }, () => Math.floor(random() * 6)).sort((a, b) => a - b),
        undefined,
        undefined
      );
      const siblings = [...files, {}, {}].sort(() => random() - 0.5);
      const orders = assignOrder(siblings);
      const numbers = orders.filter(order => order !== undefined);
      expect(orders.slice(0, numbers.length)).toEqual(numbers);
      expect(numbers.every((order, at) => at === 0 || order > numbers[at - 1])).toBe(true);
    }
  });

  it('finds a longest rising run', () => {
    expect([...longestRising([3, 0, undefined, 1, 5, 2])].sort()).toEqual([1, 3, 5]);
    expect(longestRising([])).toEqual(new Set());
  });
});
