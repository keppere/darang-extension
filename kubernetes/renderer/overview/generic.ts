import type { KubeObject } from '../columns/types';
import { kubeTimeTitle } from '../kubeTime';
import { editBool, editInt, editString, editStringList } from './editHelpers';
import {
  formatConditionsTable,
  formatCreatedAgeAndDate,
  safeString
} from './storageAccessCluster.helpers';
import type {
  EditPath,
  OverviewContext,
  OverviewEdit,
  OverviewRow,
  OverviewSection,
  OverviewTable
} from './types';

/** A scalar leaf path and its current value under `spec` or `data`. */
export interface EditableLeaf {
  path: EditPath;
  value: unknown;
}

interface FlattenOptions {
  rootPath?: EditPath;
  isSecret?: boolean;
  maxLines?: number;
  maxValLength?: number;
}

interface FlattenResult {
  lines: string[][];
  cellEdits: Array<Array<OverviewEdit | undefined>>;
  leaves: EditableLeaf[];
}

function makeEdit(
  editPath: EditPath | undefined,
  value: unknown,
  isSecret: boolean
): OverviewEdit | undefined {
  if (!editPath || isSecret) return undefined;
  if (editPath.some(step => step === 'status' || step === 'metadata')) return undefined;

  if (typeof value === 'string') {
    return editString(editPath, value.includes('\n') ? { multiline: true } : undefined);
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) ? editInt(editPath) : undefined;
  }
  if (typeof value === 'boolean') {
    return editBool(editPath);
  }
  if (Array.isArray(value)) {
    if (value.length > 0 && value.every(item => typeof item === 'string')) {
      return editStringList(editPath);
    }
    return undefined;
  }
  return undefined;
}

function flattenWithEdits(obj: unknown, opts: FlattenOptions = {}): FlattenResult {
  const maxLines = opts.maxLines ?? 300;
  const maxValLength = opts.maxValLength ?? 200;
  const rootPath = opts.rootPath;
  const isSecret = opts.isSecret ?? false;

  const lines: string[][] = [];
  const cellEdits: Array<Array<OverviewEdit | undefined>> = [];
  const leaves: EditableLeaf[] = [];
  const seen = new Set<unknown>();

  function addRow(
    path: string,
    displayVal: string,
    rawVal: unknown,
    editPath: EditPath | undefined
  ): void {
    lines.push([path, displayVal]);
    const edit = makeEdit(editPath, rawVal, isSecret);
    if (edit) {
      leaves.push({ path: edit.path, value: rawVal });
      cellEdits.push([undefined, edit]);
    } else {
      cellEdits.push([]);
    }
  }

  function walk(curr: unknown, path: string, editPath: EditPath | undefined, depth: number): void {
    if (lines.length >= maxLines) return;
    if (depth > 20) {
      addRow(path, '… [depth exceeded]', curr, undefined);
      return;
    }

    if (curr === null || curr === undefined) {
      addRow(path, '—', curr, undefined);
      return;
    }

    if (typeof curr === 'boolean' || typeof curr === 'number' || typeof curr === 'string') {
      const strVal = String(curr);
      const displayVal =
        strVal.length > maxValLength ? strVal.slice(0, maxValLength) + '…' : strVal;
      addRow(path, displayVal, curr, editPath);
      return;
    }

    if (typeof curr === 'object') {
      if (seen.has(curr)) {
        addRow(path, '[Circular]', curr, undefined);
        return;
      }
      seen.add(curr);

      if (Array.isArray(curr)) {
        if (curr.length === 0) {
          addRow(path, '[]', curr, undefined);
        } else {
          // Check if array of scalars
          const allScalars = curr.every(
            item => item === null || item === undefined || typeof item !== 'object'
          );
          if (allScalars) {
            const joined = curr
              .map(item => (item === null || item === undefined ? '—' : String(item)))
              .join(', ');
            const displayVal =
              joined.length > maxValLength ? joined.slice(0, maxValLength) + '…' : joined;
            addRow(path, displayVal, curr, editPath);
          } else {
            for (let i = 0; i < curr.length; i++) {
              if (lines.length >= maxLines) break;
              const subPath = path ? `${path}.${i}` : String(i);
              const subEditPath = editPath ? [...editPath, i] : undefined;
              walk(curr[i], subPath, subEditPath, depth + 1);
            }
          }
        }
      } else {
        const entries = Object.entries(curr as Record<string, unknown>);
        if (entries.length === 0) {
          addRow(path, '{}', curr, undefined);
        } else {
          for (const [k, v] of entries) {
            if (lines.length >= maxLines) break;
            const subPath = path ? `${path}.${k}` : k;
            const subEditPath = editPath ? [...editPath, k] : undefined;
            walk(v, subPath, subEditPath, depth + 1);
          }
        }
      }

      seen.delete(curr);
    }
  }

  // Count total entries to compute "… N more" if exceeding maxLines
  let totalCount = 0;
  const countSeen = new Set<unknown>();
  function countEntries(curr: unknown, depth: number): void {
    if (depth > 20) {
      totalCount++;
      return;
    }
    if (curr === null || curr === undefined || typeof curr !== 'object') {
      totalCount++;
      return;
    }
    if (countSeen.has(curr)) {
      totalCount++;
      return;
    }
    countSeen.add(curr);

    if (Array.isArray(curr)) {
      if (curr.length === 0) {
        totalCount++;
      } else {
        const allScalars = curr.every(
          item => item === null || item === undefined || typeof item !== 'object'
        );
        if (allScalars) {
          totalCount++;
        } else {
          for (const item of curr) {
            countEntries(item, depth + 1);
          }
        }
      }
    } else {
      const entries = Object.entries(curr as Record<string, unknown>);
      if (entries.length === 0) {
        totalCount++;
      } else {
        for (const [, v] of entries) {
          countEntries(v, depth + 1);
        }
      }
    }
    countSeen.delete(curr);
  }

  walk(obj, '', rootPath, 0);
  countEntries(obj, 0);

  if (totalCount > maxLines) {
    addRow('…', `… ${totalCount - maxLines} more`, undefined, undefined);
  }

  return { lines, cellEdits, leaves };
}

/** Flattens an arbitrary object into key/value table rows. */
export function flattenObject(obj: unknown, maxLines = 300, maxValLength = 200): string[][] {
  return flattenWithEdits(obj, { maxLines, maxValLength }).lines;
}

/**
 * Yields `{ path: EditPath, value }` for every scalar leaf under `spec` and top-level `data`.
 * Walks objects by key and arrays by index, capped at 300 entries. Empty for Secrets.
 */
export function editableLeaves(object: KubeObject): EditableLeaf[] {
  if (object.kind === 'Secret') return [];
  const leaves: EditableLeaf[] = [];
  if (object.spec && typeof object.spec === 'object') {
    leaves.push(...flattenWithEdits(object.spec, { rootPath: ['spec'] }).leaves);
  }
  if (object.data && typeof object.data === 'object') {
    leaves.push(...flattenWithEdits(object.data, { rootPath: ['data'] }).leaves);
  }
  return leaves;
}

/**
 * Generic overview for custom resources and any kind without a dedicated overview spec.
 * Returns Properties, Spec (flattened table), Status (flattened table), and Conditions (table).
 */
export function genericOverview(
  object: KubeObject,
  ctx: OverviewContext = { now: Date.now() }
): OverviewSection[] {
  const metadata = (object.metadata as Record<string, unknown> | undefined) || {};
  const createdTs = metadata.creationTimestamp as string | undefined;
  const ns =
    typeof metadata.namespace === 'string' && metadata.namespace ? metadata.namespace : undefined;

  const rows: OverviewRow[] = [
    {
      label: 'Kind',
      value: safeString(object.kind, 'Resource')
    },
    {
      label: 'API Version',
      value: safeString(object.apiVersion, '—'),
      mono: Boolean(object.apiVersion)
    },
    {
      label: 'Name',
      value: safeString(metadata.name, '—'),
      mono: Boolean(metadata.name)
    },
    {
      label: 'Namespace',
      value: safeString(ns, '—'),
      ...(ns ? { link: { kind: 'Namespace', name: ns } } : {})
    },
    {
      label: 'Created',
      value: formatCreatedAgeAndDate(createdTs, ctx.now, ctx.zone),
      ...(createdTs ? { title: kubeTimeTitle(createdTs, ctx.zone ?? 'system') } : {})
    },
    {
      label: 'Generation',
      value: metadata.generation !== undefined ? String(metadata.generation) : '—'
    },
    {
      label: 'Resource Version',
      value: safeString(metadata.resourceVersion, '—'),
      mono: Boolean(metadata.resourceVersion)
    },
    {
      label: 'UID',
      value: safeString(metadata.uid, '—'),
      mono: Boolean(metadata.uid)
    }
  ];

  const sections: OverviewSection[] = [{ rows }];
  const isSecret = object.kind === 'Secret';

  // Spec section
  if (object.spec && typeof object.spec === 'object' && Object.keys(object.spec).length > 0) {
    const specRes = flattenWithEdits(object.spec, {
      rootPath: ['spec'],
      isSecret
    });
    if (specRes.lines.length > 0) {
      const table: OverviewTable = {
        headers: ['Key', 'Value'],
        kinds: ['text', 'text'],
        lines: specRes.lines
      };
      if (specRes.cellEdits.some(row => row && row.length > 0)) {
        table.cellEdits = specRes.cellEdits;
      }
      sections.push({
        title: 'Spec',
        rows: [],
        table
      });
    }
  }

  // Data section (for ConfigMap-like kinds)
  if (object.data && typeof object.data === 'object' && Object.keys(object.data).length > 0) {
    const dataRes = flattenWithEdits(object.data, {
      rootPath: ['data'],
      isSecret
    });
    if (dataRes.lines.length > 0) {
      const table: OverviewTable = {
        headers: ['Key', 'Value'],
        kinds: ['text', 'text'],
        lines: dataRes.lines
      };
      if (dataRes.cellEdits.some(row => row && row.length > 0)) {
        table.cellEdits = dataRes.cellEdits;
      }
      sections.push({
        title: 'Data',
        rows: [],
        table
      });
    }
  }

  // Conditions section (from status.conditions if present)
  const status = object.status as Record<string, unknown> | undefined;
  if (status && typeof status === 'object') {
    const conditionsTable = formatConditionsTable(
      status.conditions,
      'lastTransitionTime',
      ctx.zone
    );
    if (conditionsTable) {
      sections.push({
        title: 'Conditions',
        rows: [],
        table: conditionsTable
      });
    }

    // Status section (excluding conditions to avoid duplication)
    const statusRemaining = { ...status };
    delete statusRemaining.conditions;

    if (Object.keys(statusRemaining).length > 0) {
      const statusRes = flattenWithEdits(statusRemaining);
      if (statusRes.lines.length > 0) {
        sections.push({
          title: 'Status',
          rows: [],
          table: {
            headers: ['Key', 'Value'],
            kinds: ['text', 'text'],
            lines: statusRes.lines
          }
        });
      }
    }
  }

  return sections;
}
