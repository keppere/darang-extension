// ──────────────────────────────────────────────
// schemaFields.ts: an inferred schema as the host's columns, and as the paths a query can name.
// ──────────────────────────────────────────────

import type { ColumnInfo } from '@shared/types/query.types';
import type { InferredField, InferredNode, InferredSchema, InferredType } from './schemaAnalyser';
import { kindLabel } from './valueText';

const MISSING_KINDS: ReadonlySet<string> = new Set(['null', 'undefined']);

/** `string`, or `int32 | string` when documents differ; `null` only when there is nothing else. */
export function typesText(types: readonly InferredType[]): string {
  const known = types.filter(({ type }) => !MISSING_KINDS.has(type));
  return (known.length > 0 ? known : types).map(({ type }) => kindLabel(type)).join(' | ');
}

/** The top-level fields, `_id` first. */
export function schemaColumns({ fields }: InferredSchema): ColumnInfo[] {
  return fields
    .filter(({ isDataKey }) => !isDataKey)
    .sort((a, b) => Number(b.name === '_id') - Number(a.name === '_id'))
    .map(({ name, types, count, outOf }) => ({
      name,
      type: typesText(types) || 'unknown',
      nullable: count < outOf || types.some(({ type }) => MISSING_KINDS.has(type)),
      isPrimaryKey: name === '_id',
      isAutoIncrement: false
    }));
}

export interface QueryPath {
  /** As a query writes it: `address.city`, and `items.sku` for a field of the objects in an array. */
  readonly path: string;
  readonly types: string;
}

/** A path cannot name a field with a dot in its name or a dollar in front, nor a key that stands for many. */
export function isAddressable({ name, isDataKey }: InferredField): boolean {
  return !isDataKey && name !== '' && !name.includes('.') && !name.startsWith('$');
}

/** Every field a query can name, a parent before its fields. */
export function queryPaths(schema: Pick<InferredSchema, 'fields'>): QueryPath[] {
  const paths = new Map<string, QueryPath>();
  const visit = (node: Pick<InferredNode, 'fields'> & { items?: InferredNode }, prefix: string) => {
    for (const field of node.fields.filter(isAddressable)) {
      const path = prefix + field.name;
      // An object and an array of objects at one path share their fields.
      if (!paths.has(path)) paths.set(path, { path, types: typesText(field.types) });
      visit(field, `${path}.`);
    }
    if (node.items) visit(node.items, prefix);
  };
  visit(schema, '');
  return [...paths.values()];
}
