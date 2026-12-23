import type { FieldInfo } from '@shared/types/query.types';
import type {
  KubeCell,
  KubeMetricsRow,
  KubeObjectRef,
  KubeTableColumn,
  KubeTableResult,
  KubeWatchEvent
} from '@ext/kubernetes/shared/types';
import { formatCpu, formatMemory } from '@ext/kubernetes/shared/kubeQuantity';
import type { ColumnContext, KubeColumnSpec, KubeLinkTarget } from './columns';
import { metricKey } from './metrics';

/** A list as the tab holds it: the server's table, plus what is needed to keep it current. */
export interface ListData {
  columns: KubeTableColumn[];
  rows: KubeCell[][];
  refs: KubeObjectRef[];
  /** Each row's whole object, index-aligned with `rows`, when the list asked for them. */
  objects?: Array<Record<string, unknown>>;
  /** Pass back to fetch the next page. */
  continue?: string;
  remaining?: number;
  resourceVersion?: string;
}

export const NAMESPACE_COLUMN = 'Namespace';
/** The column that names the object: a link to the object's own page. */
export const NAME_COLUMN = 'Name';

export const fromTable = (table: KubeTableResult): ListData => ({
  columns: table.columns,
  rows: table.rows,
  refs: table.refs,
  ...(table.objects ? { objects: table.objects } : {}),
  continue: table.continue,
  remaining: table.remaining,
  resourceVersion: table.resourceVersion
});

/** More of the same list: the next page goes after what is there. */
export const appendPage = (list: ListData, page: KubeTableResult): ListData => ({
  ...list,
  rows: [...list.rows, ...page.rows],
  refs: [...list.refs, ...page.refs],
  ...(list.objects && page.objects
    ? { objects: [...list.objects, ...page.objects] }
    : list.objects
      ? { objects: list.objects }
      : {}),
  continue: page.continue,
  remaining: page.remaining,
  // The watch must start from the newest version this list has seen.
  resourceVersion: page.resourceVersion ?? list.resourceVersion
});

/** A uid names an object for good; without one (or when only one side has it) the place in the cluster does. */
const sameObject = (a: KubeObjectRef, b: KubeObjectRef) =>
  a.uid && b.uid
    ? a.uid === b.uid
    : (a.namespace ?? '') === (b.namespace ?? '') && a.name === b.name;

/**
 * What a watch says changed, applied to the list. A modified or added object replaces the row it already has
 * (the same object, by uid), a deleted one leaves. Order is kept; a new object goes at the end.
 */
export function applyWatchEvents(list: ListData, events: readonly KubeWatchEvent[]): ListData {
  if (events.length === 0) return list;
  const rows = [...list.rows];
  const refs = [...list.refs];
  const objects = list.objects ? [...list.objects] : undefined;
  for (const event of events) {
    const at = refs.findIndex(ref => sameObject(ref, event.ref));
    if (event.type === 'DELETED') {
      if (at >= 0) {
        rows.splice(at, 1);
        refs.splice(at, 1);
        if (objects) objects.splice(at, 1);
      }
    } else if (at >= 0) {
      rows[at] = event.row;
      refs[at] = event.ref;
      if (objects) {
        if (event.object) {
          objects[at] = event.object;
        }
        // keeps the old object only if the event has none
      }
    } else {
      rows.push(event.row);
      refs.push(event.ref);
      if (objects) {
        objects.push(event.object ?? {});
      }
    }
  }
  return { ...list, rows, refs, ...(objects ? { objects } : {}) };
}

export interface GridData {
  fields: FieldInfo[];
  /** Index-aligned with `rows`; the position in {@link ListData.refs}. */
  rows: Record<string, unknown>[];
  /** Index-aligned with `rows`: for each `link` column, the object a click on the cell opens. */
  links: Array<Record<string, KubeLinkTarget> | undefined>;
}

const ROW_KEY = Symbol('kubeRowKey');

/**
 * A key a row keeps for its life (the object's uid), read by the grid so its selection follows its rows when a watch update
 * rebuilds them. The key rides on the row object itself (not as a cell), so a sort, filter or page keeps it.
 */
export const gridRowKey = (row: Record<string, unknown>, index: number): string =>
  (row as { [ROW_KEY]?: string })[ROW_KEY] ?? `#${index}`;

function keyRow(row: Record<string, unknown>, key: string): Record<string, unknown> {
  Object.defineProperty(row, ROW_KEY, { value: key, enumerable: false });
  return row;
}

/** What a click on a Name cell opens: the row's own object. */
const selfLink = (ref: KubeObjectRef | undefined): KubeLinkTarget | undefined =>
  ref && ref.name
    ? {
        kind: ref.kind ?? ref.resource,
        name: ref.name,
        ...(ref.namespace ? { namespace: ref.namespace } : {}),
        ref
      }
    : undefined;

/** What a click on a Namespace cell opens. */
const namespaceLink = (namespace: unknown): KubeLinkTarget | undefined =>
  typeof namespace === 'string' && namespace ? { kind: 'Namespace', name: namespace } : undefined;

/** What benPocket prints for an empty text cell, and for a CPU or memory reading that has not arrived. */
const EMPTY_CELL = '—';
const EMPTY_METRIC = 'N/A';

export interface ColumnContextWithMetrics extends ColumnContext {
  metrics?: ReadonlyMap<string, KubeMetricsRow>;
}

/**
 * The list as the results grid takes it. With specs and available objects, the grid is built from
 * `specs` (Namespace added in front when looking across namespaces). Without specs or without objects,
 * the server's columns are used, all of them.
 */
export function toGrid(
  list: ListData,
  showNamespace: boolean,
  specs?: KubeColumnSpec[],
  ctx?: ColumnContextWithMetrics
): GridData {
  const hasObjects = list.objects && list.objects.length === list.rows.length;
  if (specs && specs.length > 0 && hasObjects) {
    const context: ColumnContext = { now: ctx?.now ?? Date.now(), zone: ctx?.zone };
    const named = new Set<string>();
    const headers = specs.map(spec => {
      let name = spec.header;
      for (let n = 2; named.has(name); n++) name = `${spec.header} ${n}`;
      named.add(name);
      return name;
    });

    const addNamespace = showNamespace && !named.has(NAMESPACE_COLUMN);
    const fields: FieldInfo[] = [
      ...(addNamespace
        ? [{ name: NAMESPACE_COLUMN, type: 'text', nullable: true, cellKind: 'link' as const }]
        : []),
      ...specs.map((spec, index) => {
        const cellKind: FieldInfo['cellKind'] =
          spec.type === 'age'
            ? 'age'
            : spec.type === 'status'
              ? 'status'
              : spec.link || spec.header === NAMESPACE_COLUMN || spec.header === NAME_COLUMN
                ? 'link'
                : undefined;
        return {
          name: headers[index],
          type: spec.type === 'number' ? 'number' : 'text',
          nullable: true,
          ...(cellKind ? { cellKind } : {})
        };
      })
    ];
    const links: GridData['links'] = [];

    const rows = list.rows.map((_, row) => {
      const obj = list.objects![row];
      const ref = list.refs[row];
      const result: Record<string, unknown> = {};
      const rowLinks: Record<string, KubeLinkTarget> = {};
      if (addNamespace) {
        result[NAMESPACE_COLUMN] = ref?.namespace ?? null;
        const target = namespaceLink(ref?.namespace);
        if (target) rowLinks[NAMESPACE_COLUMN] = target;
      }
      specs.forEach((spec, index) => {
        const header = headers[index];
        if (spec.type === 'cpu') {
          const m = ctx?.metrics?.get(metricKey(ref));
          result[header] = m ? formatCpu(m.cpuMilli) : EMPTY_METRIC;
        } else if (spec.type === 'memory') {
          const m = ctx?.metrics?.get(metricKey(ref));
          result[header] = m ? formatMemory(m.memoryBytes) : EMPTY_METRIC;
        } else if (spec.type === 'age') {
          // The timestamp itself: the grid shows the time since and counts it every second.
          const val = spec.value(obj, context);
          result[header] = typeof val === 'string' ? val : (val ?? EMPTY_CELL);
        } else {
          const val = spec.value(obj, context);
          // benPocket prints a dash where a text cell has nothing to say; a number column stays empty.
          result[header] = val ?? (spec.type === 'number' ? null : EMPTY_CELL);
        }
        const target =
          spec.link?.(obj, context) ??
          (spec.header === NAMESPACE_COLUMN ? namespaceLink(result[header]) : undefined) ??
          (spec.header === NAME_COLUMN ? selfLink(ref) : undefined);
        if (target) rowLinks[header] = target;
      });
      links.push(Object.keys(rowLinks).length > 0 ? rowLinks : undefined);
      return keyRow(result, rowUid(obj, ref));
    });

    return { fields, rows, links };
  }

  // Without specs or without objects, the server's columns are used, all of them.
  const named = new Set<string>();
  const unique = list.columns.map(column => {
    let name = column.name;
    for (let n = 2; named.has(name); n++) name = `${column.name} ${n}`;
    named.add(name);
    return name;
  });
  const addNamespace = showNamespace && !named.has(NAMESPACE_COLUMN);
  const field = (name: string): FieldInfo => ({
    name,
    type: 'text',
    nullable: true,
    ...(name === NAMESPACE_COLUMN || name === NAME_COLUMN ? { cellKind: 'link' as const } : {})
  });
  const rows = list.rows.map((cells, row) =>
    keyRow(
      {
        ...(addNamespace ? { [NAMESPACE_COLUMN]: list.refs[row]?.namespace ?? null } : {}),
        ...Object.fromEntries(unique.map((name, index) => [name, cells[index] ?? null]))
      },
      rowUid(list.objects?.[row], list.refs[row])
    )
  );
  return {
    fields: [...(addNamespace ? [field(NAMESPACE_COLUMN)] : []), ...unique.map(field)],
    rows,
    links: rows.map((row, index) => {
      const links: Record<string, KubeLinkTarget> = {};
      const namespace = namespaceLink(row[NAMESPACE_COLUMN]);
      if (namespace) links[NAMESPACE_COLUMN] = namespace;
      const self = unique.includes(NAME_COLUMN) ? selfLink(list.refs[index]) : undefined;
      if (self) links[NAME_COLUMN] = self;
      return Object.keys(links).length > 0 ? links : undefined;
    })
  };
}

/** An object's uid, or its namespace and name when the list came without objects. */
function rowUid(
  object: Record<string, unknown> | undefined,
  ref: KubeObjectRef | undefined
): string {
  const uid = (object?.metadata as { uid?: unknown } | undefined)?.uid;
  return typeof uid === 'string' && uid ? uid : `${ref?.namespace ?? ''}/${ref?.name ?? ''}`;
}

/** The widest a column starts, and the narrowest: a long annotation must not push the other columns off screen. */
const MIN_COLUMN_WIDTH = 50;
const MIN_STATUS_WIDTH = 156;
const MAX_NAME_WIDTH = 220;
const DEFAULT_MAX_WIDTH = 220;
const SHORT_COLUMN_CAP = 124;
/** Rows looked at: the list can hold thousands. */
const WIDTH_SAMPLE_ROWS = 200;

const SHORT_VALUED_COLUMNS = new Set([
  'Controlled By',
  'Node',
  'QoS',
  'Restarts',
  'Container',
  'CPU',
  'Memory',
  'Ready'
]);

/**
 * What a header needs to be read whole: its text (monospace, 12 px) plus the type icon on its left and the menu button on its right
 * (measured on screen: 36 px was too little, `CPU` showed `CP`; 44 px still cut `Pods` and `Name`). A column narrower than this cuts its header.
 */
function headerWidthOf(fieldName: string): number {
  return Math.ceil(fieldName.length * 7.5) + 52;
}

function columnCap(fieldName: string): number {
  if (fieldName === 'Name') return MAX_NAME_WIDTH;
  if (SHORT_VALUED_COLUMNS.has(fieldName)) {
    // The header must still fit in the cap
    return Math.max(SHORT_COLUMN_CAP, headerWidthOf(fieldName));
  }
  return Math.max(DEFAULT_MAX_WIDTH, headerWidthOf(fieldName));
}

/**
 * Starting widths that fit what the columns hold (the grid sizes a column by its header alone, which cut `web-6789f6…`
 * to a prefix that two replicas share). Monospace, so a character is a fixed width.
 */
export function suggestedWidths(
  grid: Pick<GridData, 'fields' | 'rows'>,
  existingWidths?: Record<string, number>
): Record<string, number> {
  const widths: Record<string, number> = {};
  for (const field of grid.fields) {
    if (existingWidths?.[field.name] !== undefined) {
      widths[field.name] = existingWidths[field.name];
      continue;
    }
    const isAge = field.cellKind === 'age' || field.name === 'Age' || field.name === 'Last Seen';
    const isStatus = field.cellKind === 'status' || field.name === 'Status';
    let longest = field.name.length;
    for (const row of grid.rows.slice(0, WIDTH_SAMPLE_ROWS)) {
      const cell = row[field.name];
      if (cell !== null && cell !== undefined && cell !== '') {
        // Ages count up (`45s`, `12m 5s`, `3h 12m`): seven characters hold the longest, and the raw timestamp behind them is not what is drawn.
        const len = isAge ? 7 : String(cell).length;
        longest = Math.max(longest, len);
      }
    }
    const cap = columnCap(field.name);
    const calculated = longest * 8 + 20;
    const headerWidth = headerWidthOf(field.name);
    const minWidth = Math.max(isStatus ? MIN_STATUS_WIDTH : MIN_COLUMN_WIDTH, headerWidth);
    widths[field.name] = Math.min(cap, Math.max(minWidth, calculated));
  }
  return widths;
}

export type SortConfig = { column: string; direction: 'ASC' | 'DESC' } | null;

const AGE = /^(\d+)([smhdwy])/;
const AGE_SECONDS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
  y: 31536000
};

/** `3d2h` as seconds, so an Age column sorts by how old it is and not as text. */
function ageSeconds(text: string): number | undefined {
  let total = 0;
  let rest = text;
  let any = false;
  for (let m = AGE.exec(rest); m; m = AGE.exec(rest)) {
    total += Number(m[1]) * AGE_SECONDS[m[2]];
    rest = rest.slice(m[0].length);
    any = true;
  }
  return any && rest === '' ? total : undefined;
}

const isEmpty = (v: unknown) => v === null || v === undefined || v === '';

function toNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (typeof v === 'string') {
    const trimmed = v.trim();
    if (trimmed !== '' && !Number.isNaN(Number(trimmed))) {
      return Number(trimmed);
    }
  }
  return undefined;
}

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  // Empty values sort last; two different empties are equal, so the order stays antisymmetric.
  if (isEmpty(a)) return isEmpty(b) ? 0 : 1;
  if (isEmpty(b)) return -1;
  const numA = toNumber(a);
  const numB = toNumber(b);
  if (numA !== undefined && numB !== undefined) return numA - numB;
  const sa = String(a);
  const sb = String(b);
  const ageA = ageSeconds(sa);
  const ageB = ageSeconds(sb);
  if (ageA !== undefined && ageB !== undefined) return ageA - ageB;
  return sa.localeCompare(sb, undefined, { numeric: true, sensitivity: 'base' });
}

/** The positions of the rows to show, in order: filtered by the text typed, then sorted. */
export function displayOrder(
  grid: Pick<GridData, 'fields' | 'rows'>,
  filter: string,
  sort: SortConfig
): number[] {
  const terms = filter.toLowerCase().split(/\s+/).filter(Boolean);
  let order = grid.rows.map((_, index) => index);
  if (terms.length > 0) {
    order = order.filter(index => {
      const text = Object.values(grid.rows[index]).join(' ').toLowerCase();
      return terms.every(term => text.includes(term));
    });
  }
  if (sort) {
    const sign = sort.direction === 'ASC' ? 1 : -1;
    order = [...order].sort((a, b) => {
      const result = compare(grid.rows[a][sort.column], grid.rows[b][sort.column]);
      // An empty cell goes last whichever way the column is sorted.
      const empty = (v: unknown) => v === null || v === undefined || v === '';
      if (empty(grid.rows[a][sort.column]) || empty(grid.rows[b][sort.column])) return result;
      return sign * result;
    });
  }
  return order;
}

/** Automatic attempts to follow a list again before leaving it to the user's Refresh. */
const MAX_RETRIES = 8;

/** How long to wait before attempt number `attempt` (0 is the first), or `null` once it is time to stop trying. */
export function retryDelay(attempt: number): number | null {
  if (attempt >= MAX_RETRIES) return null;
  return Math.min(2000 * 2 ** attempt, 30_000);
}
