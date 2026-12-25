import { JsonPathError, readTree, type JsonNode } from './jsonPath';

export const MAX_TABLE_ROWS = 50_000;
export const MAX_TABLE_COLUMNS = 500;
/** Rows times columns: a table of many columns gets fewer rows. */
export const MAX_TABLE_CELLS = 1_000_000;
const MAX_LISTS = 100;
/** As long as a filter may be, so that every path here can be used as one. */
const MAX_PATH_LENGTH = 1000;

/** The column of values that are not objects. */
const VALUE_COLUMN = 'value';

/** The lists at one path of a reply. Those inside the items of another list count as one. */
export interface ReplyList {
  /** As a filter takes it, such as `$.orders[*].lines`. */
  path: string;
  count: number;
  hasObjects: boolean;
}

/** A value as JSON, the way the server wrote it. `undefined` where an item lacks the key. */
export type TableCell = string | undefined;

export interface ReplyRows {
  columns: string[];
  /** Each aligned to `columns`. */
  rows: TableCell[][];
  /** How many there are, shown or not. */
  rowCount: number;
  columnCount: number;
}

export type HttpReplyTable =
  | (ReplyRows & {
      ok: true;
      /** Lists of objects first, then the longest first. */
      lists: ReplyList[];
      /** How many there are, listed or not. */
      listCount: number;
      path: string;
    })
  | { ok: false; reason: 'too-large' | 'not-json' | 'no-list' };

const PLAIN_NAME = /^[\p{L}\p{N}_$-]+$/u;
const STRING_OR_SPACES = /("[^"\\]*(?:\\.[^"\\]*)*")|\s+/gs;

const isObject = ({ keys }: JsonNode): boolean => keys !== undefined;

/** What a string or key means. One with a character JSON does not allow is taken as it is written. */
export function textOfString(written: string): string {
  try {
    return String(JSON.parse(written));
  } catch {
    return written.replace(/^"|"$/g, '');
  }
}

function stepTo(name: string): string {
  if (PLAIN_NAME.test(name)) return `.${name}`;
  return `['${name.replace(/[\\']/g, '\\$&')}']`;
}

/** Every array in the text by its path, in the order they are written. */
function findArrays(text: string, root: JsonNode): Map<string, JsonNode[]> {
  const found = new Map<string, JsonNode[]>();
  const pending = [{ node: root, path: '$' }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { node, path } = next;
    const { keys, children = [] } = node;
    if (!keys) {
      const same = found.get(path);
      if (same) same.push(node);
      else found.set(path, [node]);
    }
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (!child.children) continue;
      const key = keys?.[index];
      const childPath = path + (key ? stepTo(textOfString(text.slice(...key))) : '[*]');
      if (childPath.length <= MAX_PATH_LENGTH) pending.push({ node: child, path: childPath });
    }
  }
  return found;
}

/** Objects become rows, with the columns in the order their keys first appear. */
function readRows(text: string, items: readonly JsonNode[]): ReplyRows {
  const written = ({ start, end, children }: JsonNode): string => {
    const value = text.slice(start, end);
    return children ? value.replace(STRING_OR_SPACES, '$1') : value;
  };
  const candidates = items.slice(0, MAX_TABLE_ROWS);
  const places = new Map<string, number>();
  const placeOf = (name: string): number => {
    const place = places.get(name) ?? places.size;
    places.set(name, place);
    return place;
  };
  // Only the columns of rows that are shown: those of the rest would be empty, and leave room for fewer rows.
  const placed: number[][] = [];
  for (const item of candidates) {
    const known = places.size;
    const row = item.keys
      ? item.keys.map(key => placeOf(textOfString(text.slice(...key))))
      : [placeOf(VALUE_COLUMN)];
    if ((placed.length + 1) * Math.min(places.size, MAX_TABLE_COLUMNS) > MAX_TABLE_CELLS) {
      for (const name of [...places.keys()].slice(known)) places.delete(name);
      break;
    }
    placed.push(row);
  }
  const columns = [...places.keys()].slice(0, MAX_TABLE_COLUMNS);
  const rows = placed.map((rowPlaces, index) => {
    const item = candidates[index];
    const row = new Array<TableCell>(columns.length).fill(undefined);
    rowPlaces.forEach((place, at) => {
      if (place < columns.length)
        row[place] = written(item.keys ? (item.children ?? [])[at] : item);
    });
    return row;
  });
  return { columns, rows, rowCount: items.length, columnCount: places.size };
}

/** The lists in a JSON text, and the one at `path` as rows. Without such a list, the first. */
export function tableOf(text: string, path?: string): HttpReplyTable {
  let root: JsonNode;
  try {
    root = readTree(text);
  } catch (err) {
    if (err instanceof JsonPathError) return { ok: false, reason: 'not-json' };
    throw err;
  }
  const arrays = findArrays(text, root);
  const all = [...arrays].map(([listPath, nodes]): ReplyList => ({
    path: listPath,
    count: nodes.reduce((sum, { children = [] }) => sum + children.length, 0),
    hasObjects: nodes.some(({ children = [] }) => children.some(isObject))
  }));
  all.sort((a, b) => Number(b.hasObjects) - Number(a.hasObjects) || b.count - a.count);
  const lists = all.slice(0, MAX_LISTS);
  const chosen = all.find(list => list.path === path) ?? lists.at(0);
  if (!chosen) return { ok: false, reason: 'no-list' };
  const items = (arrays.get(chosen.path) ?? []).flatMap(({ children = [] }) => children);
  return {
    ok: true,
    lists,
    listCount: all.length,
    path: chosen.path,
    ...readRows(text, items)
  };
}
