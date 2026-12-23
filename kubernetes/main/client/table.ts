import type {
  KubeCell,
  KubeObjectRef,
  KubeResourceInfo,
  KubeTableColumn,
  KubeTableResult
} from '@ext/kubernetes/shared/types';
import { stripSecret } from './redact';
import { isRecord } from '@shared/utils/guards';

type Obj = Record<string, unknown>;
/** Ask for the server's own table instead of a bare list: the columns `kubectl get` prints. */
export const TABLE_ACCEPT = 'application/json;as=Table;g=meta.k8s.io;v=v1';

/** Cells are shown as text, numbers and booleans; anything structured is flattened so a grid can hold it. */
export function toCell(value: unknown): KubeCell {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return value;
  }
  return JSON.stringify(value);
}

export function refOf(info: KubeResourceInfo, object: unknown): KubeObjectRef {
  const metadata = isRecord(object) && isRecord(object.metadata) ? object.metadata : {};
  return {
    group: info.group,
    version: info.version,
    resource: info.resource,
    kind: info.kind,
    ...(typeof metadata.namespace === 'string' ? { namespace: metadata.namespace } : {}),
    name: typeof metadata.name === 'string' ? metadata.name : '',
    ...(typeof metadata.uid === 'string' ? { uid: metadata.uid } : {})
  };
}

/** The rows of a Table (or of one watch event's Table), with the identity of each. */
export function tableRows(
  info: KubeResourceInfo,
  table: unknown,
  withObjects = false
): { rows: KubeCell[][]; refs: KubeObjectRef[]; objects?: Array<Record<string, unknown>> } {
  const rows: KubeCell[][] = [];
  const refs: KubeObjectRef[] = [];
  const objects: Array<Record<string, unknown>> = [];
  const list = isRecord(table) && Array.isArray(table.rows) ? table.rows : [];
  let allHaveObjects = withObjects;
  for (const row of list) {
    if (!isRecord(row)) continue;
    rows.push((Array.isArray(row.cells) ? row.cells : []).map(toCell));
    refs.push(refOf(info, row.object));
    if (withObjects) {
      if (isRecord(row.object) && row.object.kind !== 'PartialObjectMetadata') {
        objects.push(stripSecret(row.object) as Record<string, unknown>);
      } else {
        allHaveObjects = false;
      }
    }
  }
  return {
    rows,
    refs,
    ...(withObjects && allHaveObjects ? { objects } : {})
  };
}

function columnsOf(table: Obj): KubeTableColumn[] {
  const defs = Array.isArray(table.columnDefinitions) ? table.columnDefinitions : [];
  return defs.filter(isRecord).map(def => ({
    name: String(def.name ?? ''),
    type: String(def.type ?? 'string'),
    ...(typeof def.description === 'string' ? { description: def.description } : {}),
    priority: typeof def.priority === 'number' ? def.priority : 0
  }));
}

/**
 * A list answer as a {@link KubeTableResult}. A server that predates Tables answers with a plain list;
 * that still gets a Name column (and Namespace, and Age), so no kind is ever empty-handed.
 */
export function toTableResult(
  info: KubeResourceInfo,
  body: unknown,
  withObjects = false
): KubeTableResult {
  const doc = isRecord(body) ? body : {};
  const meta = isRecord(doc.metadata) ? doc.metadata : {};
  const paging = {
    ...(typeof meta.continue === 'string' && meta.continue ? { continue: meta.continue } : {}),
    ...(typeof meta.remainingItemCount === 'number' ? { remaining: meta.remainingItemCount } : {}),
    ...(typeof meta.resourceVersion === 'string' ? { resourceVersion: meta.resourceVersion } : {})
  };

  if (doc.kind === 'Table') {
    return {
      resource: info,
      columns: columnsOf(doc),
      ...tableRows(info, doc, withObjects),
      ...paging
    };
  }

  const items = Array.isArray(doc.items) ? doc.items : [];
  const columns: KubeTableColumn[] = [
    { name: 'Name', type: 'string', priority: 0 },
    ...(info.namespaced ? [{ name: 'Namespace', type: 'string', priority: 0 }] : []),
    { name: 'Created', type: 'date', priority: 0 }
  ];
  const rows: KubeCell[][] = [];
  const refs: KubeObjectRef[] = [];
  const objects: Array<Record<string, unknown>> = [];
  for (const item of items) {
    const ref = refOf(info, item);
    const created =
      isRecord(item) && isRecord(item.metadata) ? item.metadata.creationTimestamp : null;
    rows.push([ref.name, ...(info.namespaced ? [ref.namespace ?? null] : []), toCell(created)]);
    refs.push(ref);
    if (withObjects && isRecord(item)) {
      objects.push(stripSecret(item) as Record<string, unknown>);
    }
  }
  return {
    resource: info,
    columns,
    rows,
    refs,
    ...(withObjects && objects.length === rows.length ? { objects } : {}),
    ...paging
  };
}
