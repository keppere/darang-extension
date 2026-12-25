/**
 * The place of a file among its neighbours is a number in the file itself. New ones leave gaps, so that one request can be
 * added or moved between two others without a change to either: a list of names in one file would change with every
 * request, and two branches that each add one would conflict there.
 */
const STEP = 1000;
/** Beyond this, a number and the next one could be the same. */
const MAX_ORDER = 1e12;

export const readOrder = (value: unknown): number | undefined =>
  typeof value === 'number' && Math.abs(value) <= MAX_ORDER ? value : undefined;

/** The places in `positions` of one of its longest rising runs. `undefined` is in none. */
export function longestRising(positions: readonly (number | undefined)[]): Set<number> {
  const previous: number[] = [];
  /** By length, the place where the run of that length with the lowest end ends. */
  const ends: number[] = [];
  positions.forEach((position, at) => {
    if (position === undefined) return;
    let low = 0;
    let high = ends.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((positions[ends[middle]] ?? 0) < position) low = middle + 1;
      else high = middle;
    }
    previous[at] = low === 0 ? -1 : ends[low - 1];
    ends[low] = at;
  });
  const rising = new Set<number>();
  for (let at = ends.at(-1) ?? -1; at !== -1; at = previous[at]) rising.add(at);
  return rising;
}

/** `count` numbers between two others, evenly spread and whole where there is room. `undefined` when there is none. */
function between(
  low: number | undefined,
  high: number | undefined,
  count: number
): number[] | undefined {
  const spread = (at: number): number => {
    if (low === undefined) return high === undefined ? at * STEP : high - (count + 1 - at) * STEP;
    return high === undefined ? low + at * STEP : low + ((high - low) * at) / (count + 1);
  };
  const isRoomy = low !== undefined && high !== undefined && high - low > count + 1;
  const numbers = Array.from({ length: count }, (_, index) =>
    isRoomy ? Math.round(spread(index + 1)) : spread(index + 1)
  );
  if (numbers.some(number => Math.abs(number) > MAX_ORDER)) return undefined;
  const all = [
    ...(low === undefined ? [] : [low]),
    ...numbers,
    ...(high === undefined ? [] : [high])
  ];
  return all.every((number, at) => at === 0 || number > all[at - 1]) ? numbers : undefined;
}

export interface Sibling {
  /** Where its file is among its neighbours now. Without it, it is new here. */
  position?: number;
  /** What its file says. */
  order?: number;
  /** Where its file will be. Those without a number go by it. */
  path?: string;
}

/**
 * The number each file gets, for siblings in the order they are to have. As few as possible are changed. Files without a
 * number come last, by name, so those that end the list in that order need none.
 */
export function assignOrder(siblings: readonly Sibling[]): (number | undefined)[] {
  const inPlace = longestRising(siblings.map(({ position }) => position));
  // Two branches can each have added a file at the same place. Equal numbers go by id, and are left alone.
  let end = siblings.length;
  while (end > 0 && inPlace.has(end - 1) && siblings[end - 1].order === undefined) {
    const [path = '', next] = [siblings[end - 1].path, siblings[end]?.path];
    if (next !== undefined && path > next) break;
    end--;
  }
  const isNumbered = siblings.slice(0, end).every(({ order }) => order !== undefined);
  if (inPlace.size === siblings.length && isNumbered) return siblings.map(({ order }) => order);
  const orders = siblings.map(({ order }, at) => (inPlace.has(at) ? order : undefined));

  let low: number | undefined;
  for (let at = 0; at < end; at++) {
    const own = orders[at];
    if (own !== undefined && (low === undefined || own > low)) {
      low = own;
      continue;
    }
    // Whoever is in the way of a run without room gets a new number too.
    for (let next = at + 1; ; next++) {
      const high = next < end ? orders[next] : undefined;
      if (next < end && high === undefined) continue;
      const numbers = between(low, high, next - at);
      if (!numbers) {
        if (next < end) continue;
        // No room up to the largest number there is: everything gets a new one.
        return siblings.map((_, index) => (index < end ? (index + 1) * STEP : undefined));
      }
      numbers.forEach((number, index) => (orders[at + index] = number));
      break;
    }
    low = orders[at];
  }
  return orders;
}
