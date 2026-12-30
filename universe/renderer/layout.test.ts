import { describe, expect, it } from 'vitest';
import { labelsThatFit, placeTooltip, type Label } from './layout';

const label = (text: string, x: number, y: number, size: number): Label => ({
  text,
  x,
  y,
  width: text.length * 6,
  size,
  alpha: 1
});
const names = (labels: Label[]) => labelsThatFit(labels).map(l => l.text);

describe('labelsThatFit', () => {
  it('keeps the bigger body’s name where two would overlap, whatever their order', () => {
    const mercury = label('Mercury', 100, 100, 1);
    const sun = label('Sun', 110, 104, 9);
    expect(names([mercury, sun])).toEqual(['Sun']);
    expect(names([sun, mercury])).toEqual(['Sun']);
  });

  it('keeps names that only come close, and one whose rival was itself left out', () => {
    expect(names([label('Sun', 100, 100, 9), label('Earth', 100, 114, 2)])).toHaveLength(2);
    // Venus lies over the Sun and Earth over Venus only: with Venus gone there is room for Earth.
    expect(
      names([label('Earth', 140, 100, 2), label('Venus', 112, 100, 3), label('Sun', 100, 100, 9)])
    ).toEqual(['Sun', 'Earth']);
  });
});

describe('placeTooltip', () => {
  const size = { width: 200, height: 80 };
  const bounds = { left: 0, top: 0, right: 800, bottom: 600 };
  const card = { left: 480, top: 520, right: 790, bottom: 590 };

  it('opens below and to the right of the pointer, and on another side at an edge', () => {
    expect(placeTooltip({ x: 100, y: 100 }, size, bounds, [])).toEqual({ left: 114, top: 114 });
    expect(placeTooltip({ x: 780, y: 100 }, size, bounds, [])).toEqual({ left: 566, top: 114 });
    expect(placeTooltip({ x: 780, y: 590 }, size, bounds, [])).toEqual({ left: 566, top: 496 });
  });

  it('never lies over the card or leaves the window, wherever the pointer is', () => {
    for (let x = 0; x <= 800; x += 20) {
      for (let y = 0; y <= 600; y += 20) {
        const at = placeTooltip({ x, y }, size, bounds, [card]);
        const right = at.left + size.width;
        const bottom = at.top + size.height;
        expect(at.left >= 0 && at.top >= 0 && right <= 800 && bottom <= 600).toBe(true);
        expect(at.left < card.right && right > card.left && bottom > card.top).toBe(false);
      }
    }
  });

  it('stays in the window, above what is in the way, when no side is free', () => {
    const narrow = { left: 0, top: 0, right: 230, bottom: 300 };
    const footer = { left: 0, top: 200, right: 230, bottom: 300 };
    expect(placeTooltip({ x: 115, y: 190 }, size, narrow, [footer])).toEqual({
      left: 22,
      top: 112
    });
  });
});
