// ──────────────────────────────────────────────
// schemaRows.ts: an analysed schema as the lines of the Schema tab, and in words what the analysis read.
// ──────────────────────────────────────────────

import type { IsOpen } from './documentRows';
import type { InferredField, InferredNode, InferredSchema, PathExamples } from './schemaAnalyser';
import { isAddressable } from './schemaFields';
import { SCHEMA_BUDGETS, type MongoSchemaAnalysis } from './schemaOps';
import { kindLabel } from './valueText';

export interface SchemaRowType {
  readonly label: string;
  /** Its share of the values; absent when all of them have this type, or none was seen. */
  readonly share?: string;
}

export interface SchemaRow {
  readonly id: string;
  readonly parentId?: string;
  readonly depth: number;
  readonly name: string;
  /** As a query names it; absent where none can. */
  readonly queryPath?: string;
  /** A field; or the items of an array, or all the keys of an object that look like data. */
  readonly kind: 'field' | 'items' | 'dataKeys';
  readonly types: readonly SchemaRowType[];
  /** How often the field is there. The items of an array have none. */
  readonly presence?: { readonly ratio: number; readonly text: string; readonly detail: string };
  readonly examples: readonly string[];
  readonly toggle?: 'open' | 'closed';
}

/** Never rounded to 0% or 100% when it is neither. */
export function percentText(count: number, outOf: number): string {
  if (outOf === 0 || count === 0) return '0%';
  if (count === outOf) return '100%';
  const percent = Math.round((100 * count) / outOf);
  if (percent === 0) return '<1%';
  return percent === 100 ? '>99%' : `${percent}%`;
}

function rowTypes({ types }: InferredNode): SchemaRowType[] {
  const total = types.reduce((sum, { count }) => sum + count, 0);
  return types.map(({ type, count }) => ({
    label: kindLabel(type),
    ...(count > 0 && count < total && { share: percentText(count, total) })
  }));
}

function presenceOf({ count, outOf }: InferredField): SchemaRow['presence'] {
  if (count === 0) {
    return { ratio: 0, text: 'not seen', detail: 'Only the validator of the collection names it' };
  }
  const detail = `In ${count.toLocaleString('en-US')} of ${outOf.toLocaleString('en-US')}`;
  return { ratio: count / outOf, text: percentText(count, outOf), detail };
}

/** The lines that show, a parent before what is in it. */
export function schemaRows(
  schema: Pick<InferredSchema, 'fields'>,
  examples: readonly PathExamples[],
  isOpen: IsOpen
): SchemaRow[] {
  const examplesAt = new Map(examples.map(({ path, values }) => [path, values]));
  const rows: SchemaRow[] = [];
  const add = (
    node: InferredNode,
    own: Pick<SchemaRow, 'name' | 'kind' | 'presence' | 'parentId' | 'queryPath'>,
    depth: number,
    /** Of the fields inside; absent below what a query cannot name. */
    prefix: string | undefined
  ) => {
    const hasInside = node.fields.length > 0 || node.items !== undefined;
    const isShown = hasInside && isOpen(node.path, depth);
    rows.push({
      ...own,
      id: node.path,
      depth,
      types: rowTypes(node),
      examples: examplesAt.get(node.path) ?? [],
      ...(hasInside && { toggle: isShown ? 'open' : 'closed' })
    });
    if (!isShown) return;
    addFields(node.fields, depth + 1, prefix, node.path);
    if (node.items) {
      // A query looks into the items of an array by itself.
      const own = { name: 'items', kind: 'items', parentId: node.path } as const;
      add(node.items, own, depth + 1, prefix);
    }
  };
  const addFields = (
    fields: readonly InferredField[],
    depth: number,
    prefix: string | undefined,
    parentId?: string
  ) => {
    for (const field of fields) {
      const kind = field.isDataKey ? 'dataKeys' : 'field';
      const queryPath =
        prefix !== undefined && isAddressable(field) ? prefix + field.name : undefined;
      const own = {
        name: field.name,
        kind,
        presence: presenceOf(field),
        parentId,
        queryPath
      } as const;
      add(field, own, depth, queryPath === undefined ? undefined : `${queryPath}.`);
    }
  };
  addFields(schema.fields, 0, '');
  return rows;
}

const COMPACT_FROM = 10_000;
const UNITS = [
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K']
] as const;

/** `8,500`, `24 K`, `2.4 M`. */
export function shortCount(count: number): string {
  if (count < COMPACT_FROM) return count.toLocaleString('en-US');
  // 999,950 and more would round to `1000 K`.
  const [size, unit] = UNITS.find(([from]) => count >= from * 0.99995) ?? UNITS[2];
  const scaled = count / size;
  return `${scaled < 100 ? Number(scaled.toFixed(1)) : Math.round(scaled)} ${unit}`;
}

/** Which documents the schema comes from: `From 1,000 of 2,400,000 documents, picked at random`. */
export function sourceText({
  schema,
  source,
  total,
  budget,
  cutBy
}: Pick<MongoSchemaAnalysis, 'schema' | 'source' | 'total' | 'budget' | 'cutBy'>): string {
  const { documentCount } = schema;
  const read = documentCount.toLocaleString('en-US');
  const documents = documentCount === 1 ? 'document' : 'documents';
  if (source === 'sample') {
    const all = total === undefined ? '' : ` of ${total.toLocaleString('en-US')}`;
    return `From ${read}${all} documents, picked at random`;
  }
  // The server had no more to give.
  if (!cutBy && documentCount < SCHEMA_BUDGETS[budget].documents) {
    return documentCount === 1 ? 'From the only document' : `From all ${read} documents`;
  }
  const all =
    total !== undefined && total > documentCount ? ` of ${total.toLocaleString('en-US')}` : '';
  return `From the first ${read}${all} ${all ? 'documents' : documents}`;
}

/** Why fewer documents were read than asked for. */
export function cutText({
  cutBy,
  budget
}: Pick<MongoSchemaAnalysis, 'cutBy' | 'budget'>): string | undefined {
  const { bytes, maxTimeMs } = SCHEMA_BUDGETS[budget];
  switch (cutBy) {
    case undefined:
      return undefined;
    case 'size':
      return `Reading ended at ${bytes / (1024 * 1024)} MB, so rare fields can be missing.`;
    case 'time':
      return `Reading ended after ${maxTimeMs / 1000} seconds, so rare fields can be missing.`;
    default:
      return cutBy satisfies never;
  }
}
