import type { KubeLinkTarget } from '../columns/types';
import type { EditControl, EditPath, OverviewTable, OverviewTableEdit } from '../overview/types';
import { REMOVE } from './controls';
import { formatInput } from './controls';
import { deepEqual } from './draft';
import { readAt } from './paths';
import { isRecord } from '@shared/utils/guards';

/**
 * The rows of an editable table, as a grid shows them, computed from the live object and the draft's list or map. Pure: the grid
 * (`KubeGrid` in CRUD mode) draws these, and the page writes the result of the operations below back into the draft, whole.
 *
 * A row is a live item that is still there (`kept`, maybe with edited cells), an item that is not in the live object (`new`), or a live
 * item the draft no longer has (`deleted`: it stays on screen, struck through, until the change is applied or taken back).
 */
export interface ModelRow {
  /** Stable for the row's life on the page (`o3`: the live item 3; `n1`: the second new item), so a selection follows it. */
  id: string;
  state: 'kept' | 'new' | 'deleted';
  /** The index in the draft's list; absent for a deleted row. */
  itemIndex?: number;
  /** The index in the live list; absent for a new row. */
  origin?: number;
  /** The row cannot be edited or removed here (an env var that comes from a Secret). */
  locked: boolean;
  /** The cell text by column header. */
  cells: Record<string, string>;
  /** The columns whose cell differs from the live row. */
  changed: Set<string>;
  links: Record<string, KubeLinkTarget | undefined>;
}

export interface GridModel {
  rows: ModelRow[];
}

/** `item` with the value at `field` (keys only) set, or removed for `REMOVE` (a map left empty by it goes too). */
export function withField(item: unknown, field: EditPath, value: unknown): unknown {
  const keys = field.filter((step): step is string => typeof step === 'string');
  if (keys.length !== field.length || keys.length === 0) return item;
  const set = (node: unknown, depth: number): unknown => {
    const base = isRecord(node) ? { ...node } : {};
    const key = keys[depth];
    if (depth === keys.length - 1) {
      if (value === REMOVE) delete base[key];
      else base[key] = value;
    } else {
      const child = set(base[key], depth + 1);
      if (isRecord(child) && Object.keys(child).length === 0) delete base[key];
      else base[key] = child;
    }
    return base;
  };
  return set(item, 0);
}

/**
 * Which live item each draft item started as: an unchanged item first, else the one with the same key, else the one at the same
 * place that still shares a field with it (a renamed container keeps its image). An item that matches none is new.
 */
export function matchOrigins(
  liveItems: unknown[],
  items: unknown[],
  edit: Pick<OverviewTableEdit, 'key' | 'newItem'>
): Array<number | undefined> {
  const taken = new Set<number>();
  const origins: Array<number | undefined> = items.map(item => {
    const same = liveItems.findIndex((live, j) => !taken.has(j) && deepEqual(live, item));
    if (same < 0) return undefined;
    // Claimed at once: two identical items must not both take the first original.
    taken.add(same);
    return same;
  });
  items.forEach((item, i) => {
    if (origins[i] !== undefined) return;
    const byKey =
      edit.key && isRecord(item)
        ? liveItems.findIndex(
            (live, j) =>
              !taken.has(j) &&
              isRecord(live) &&
              live[edit.key!] !== undefined &&
              item[edit.key!] !== undefined &&
              String(live[edit.key!]) === String(item[edit.key!])
          )
        : -1;
    let j = byKey;
    if (j < 0 && i < liveItems.length && !taken.has(i)) {
      const live = liveItems[i];
      const template = edit.newItem ?? {};
      const shared =
        isRecord(item) && isRecord(live)
          ? Object.keys(item).filter(
              field =>
                item[field] !== undefined &&
                !deepEqual(item[field], template[field]) &&
                deepEqual(item[field], live[field])
            )
          : [];
      if (shared.length > 0) j = i;
    }
    if (j >= 0) {
      origins[i] = j;
      taken.add(j);
    }
  });
  return origins;
}

/** The rows of a list-backed table. `liveItems` is the object's list, `items` the draft's (the same list when nothing was edited). */
export function listModel(
  table: OverviewTable,
  edit: OverviewTableEdit,
  liveItems: unknown[],
  items: unknown[]
): GridModel {
  const origins = matchOrigins(liveItems, items, edit);
  const isLocked = (item: unknown) =>
    isRecord(item) && (edit.lockedWhenItemHas ?? []).some(key => key in item);

  const rowOf = (itemIndex: number | undefined, origin: number | undefined): ModelRow => {
    const item = itemIndex === undefined ? liveItems[origin!] : items[itemIndex];
    const state: ModelRow['state'] =
      itemIndex === undefined ? 'deleted' : origin === undefined ? 'new' : 'kept';
    const locked = state !== 'new' && isLocked(item);
    const cells: Record<string, string> = {};
    const changed = new Set<string>();
    const links: ModelRow['links'] = {};
    table.headers.forEach((header, col) => {
      const colEdit = edit.columns[col];
      const display = origin !== undefined ? (table.lines[origin]?.[col] ?? '') : '';
      if (origin !== undefined) links[header] = table.links?.[origin]?.[col];
      if (colEdit && state !== 'deleted' && !locked) {
        // The editor starts from the value in the manifest, never from the text the page drew for it.
        cells[header] = formatInput(colEdit.control, readAt(item, colEdit.field));
        if (
          state === 'kept' &&
          !deepEqual(readAt(item, colEdit.field), readAt(liveItems[origin!], colEdit.field))
        ) {
          changed.add(header);
        }
      } else {
        cells[header] = display;
      }
      if (state === 'new') changed.add(header);
    });
    return {
      id: origin !== undefined ? `o${origin}` : `n${itemIndex}`,
      state,
      itemIndex,
      origin,
      locked,
      cells,
      changed,
      links
    };
  };

  // Deleted live items stay where they were: before the first kept item that came after them.
  const keptOrigins = new Set(origins.filter((o): o is number => o !== undefined));
  const deleted = liveItems.map((_, j) => j).filter(j => !keptOrigins.has(j));
  const rows: ModelRow[] = [];
  let next = 0;
  items.forEach((_, i) => {
    const origin = origins[i];
    if (origin !== undefined) {
      while (next < deleted.length && deleted[next] < origin)
        rows.push(rowOf(undefined, deleted[next++]));
    }
    rows.push(rowOf(i, origin));
  });
  while (next < deleted.length) rows.push(rowOf(undefined, deleted[next++]));
  return { rows };
}

/** The list with one cell of a row changed. */
export function listEdit(
  items: unknown[],
  row: ModelRow,
  field: EditPath,
  value: unknown
): unknown[] {
  if (row.itemIndex === undefined || row.locked) return items;
  return items.map((item, k) => (k === row.itemIndex ? withField(item, field, value) : item));
}

/** The list without these rows (a deleted row is already out; a locked one stays). */
export function listRemove(items: unknown[], rows: ModelRow[]): unknown[] {
  const gone = new Set(
    rows.filter(r => !r.locked && r.itemIndex !== undefined).map(r => r.itemIndex)
  );
  return gone.size === 0 ? items : items.filter((_, k) => !gone.has(k));
}

/** The list with these deleted rows back in, each before the first item that came after it. */
export function listRestore(
  items: unknown[],
  liveItems: unknown[],
  rows: ModelRow[],
  edit: Pick<OverviewTableEdit, 'key' | 'newItem'>
): unknown[] {
  const back = rows
    .filter(r => r.state === 'deleted' && r.origin !== undefined)
    .map(r => r.origin!)
    .sort((a, b) => a - b);
  if (back.length === 0) return items;
  const origins = matchOrigins(liveItems, items, edit);
  const next = [...items];
  const nextOrigins = [...origins];
  for (const origin of back) {
    const at = nextOrigins.findIndex(o => o !== undefined && o > origin);
    const position = at < 0 ? next.length : at;
    next.splice(position, 0, structuredClone(liveItems[origin]));
    nextOrigins.splice(position, 0, origin);
  }
  return next;
}

/** The list with one more item, made from the table's template. */
export function listAdd(items: unknown[], edit: Pick<OverviewTableEdit, 'newItem'>): unknown[] {
  return [...items, structuredClone(edit.newItem ?? {})];
}

// ── Key/value blocks (labels, annotations, node selectors, ConfigMap data) ───────────────────────────────────────────────────

export const MAP_KEY = 'Key';
export const MAP_VALUE = 'Value';

/** A block's pairs in the order the draft has them. */
export type Pairs = Array<[string, string]>;

export const pairsOf = (value: unknown): Pairs =>
  isRecord(value) ? Object.entries(value).map(([k, v]) => [k, String(v)]) : [];

/** The rows of a key/value block: its pairs, with the live pairs the draft dropped still shown struck through. */
export function mapModel(live: Pairs, draft: Pairs): GridModel {
  const liveKeys = new Set(live.map(([k]) => k));
  const draftKeys = new Set(draft.map(([k]) => k));
  const liveValue = new Map(live);
  const rowOf = (key: string, value: string, state: ModelRow['state']): ModelRow => ({
    id: state === 'new' ? `n${key}` : `o${key}`,
    state,
    locked: false,
    cells: { [MAP_KEY]: key, [MAP_VALUE]: value },
    changed:
      state === 'new'
        ? new Set([MAP_KEY, MAP_VALUE])
        : state === 'kept' && liveValue.get(key) !== value
          ? new Set([MAP_VALUE])
          : new Set(),
    links: {}
  });
  const rows: ModelRow[] = [];
  const dropped = live.filter(([k]) => !draftKeys.has(k));
  let next = 0;
  for (const [key, value] of draft) {
    if (liveKeys.has(key)) {
      const at = live.findIndex(([k]) => k === key);
      while (next < dropped.length && live.findIndex(([k]) => k === dropped[next][0]) < at) {
        rows.push(rowOf(dropped[next][0], dropped[next][1], 'deleted'));
        next++;
      }
    }
    rows.push(rowOf(key, value, liveKeys.has(key) ? 'kept' : 'new'));
  }
  while (next < dropped.length) {
    rows.push(rowOf(dropped[next][0], dropped[next][1], 'deleted'));
    next++;
  }
  return { rows };
}

/** The pairs with one cell of a row changed: a new value, or a new key (the pair keeps its place). `null` when the key is not usable. */
export function mapEdit(
  draft: Pairs,
  key: string,
  column: typeof MAP_KEY | typeof MAP_VALUE,
  value: string
): { pairs: Pairs } | { error: string } {
  if (column === MAP_VALUE)
    return { pairs: draft.map(([k, v]) => (k === key ? [k, value] : [k, v])) };
  const renamed = value.trim();
  if (!renamed) return { error: 'A key is required' };
  if (renamed !== key && draft.some(([k]) => k === renamed))
    return { error: `${renamed} is already there` };
  return { pairs: draft.map(([k, v]) => (k === key ? [renamed, v] : [k, v])) };
}

/** The pairs without these keys. */
export const mapRemove = (draft: Pairs, keys: string[]): Pairs =>
  draft.filter(([k]) => !keys.includes(k));

/** The pairs with these live pairs back in, each before the first pair that came after it in the live block. */
export function mapRestore(draft: Pairs, live: Pairs, keys: string[]): Pairs {
  const next = [...draft];
  for (const key of keys) {
    const at = live.findIndex(([k]) => k === key);
    if (at < 0 || next.some(([k]) => k === key)) continue;
    const after = next.findIndex(([k]) => live.findIndex(([l]) => l === k) > at);
    next.splice(after < 0 ? next.length : after, 0, live[at]);
  }
  return next;
}

/** The pairs with an empty one at the end (the key is typed into it). Nothing is added while an empty key is waiting to be filled. */
export const mapAdd = (draft: Pairs): Pairs =>
  draft.some(([k]) => k === '') ? draft : [...draft, ['', '']];

/** The map to write into the draft for these pairs: an emptied block removes the field. */
export const pairsValue = (pairs: Pairs): unknown =>
  pairs.length === 0 ? REMOVE : Object.fromEntries(pairs);

export type { EditControl };
