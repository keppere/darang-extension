// ──────────────────────────────────────────────
// ElasticsearchAdapter — Row mutation (updateRow, deleteRow, insertRow).
// Implements optimistic concurrency control via _seq_no and _primary_term
// conditional writes on index documents.
// ──────────────────────────────────────────────

import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { enrichEsError, type EsHttpError } from './ElasticsearchAdapter.core';

export interface ElasticsearchAdapterDmlMixin {
  updateRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number; seqNo?: number; primaryTerm?: number }>;
  deleteRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number }>;
  insertRow(
    database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{
    affectedRows: number;
    insertId?: number | string;
    seqNo?: number;
    primaryTerm?: number;
  }>;
  buildEditabilityContext(
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext>;
}

function handleDmlError(err: unknown, id: string, table: string): never {
  const e = err as EsHttpError | undefined;
  let body = e?.body ?? e?.meta?.body;
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body);
    } catch {
      // not json
    }
  }
  const parsed = typeof body === 'object' ? body : undefined;

  const statusCode = e?.statusCode ?? e?.meta?.statusCode ?? parsed?.status;
  const esError = typeof parsed?.error === 'object' ? parsed.error : undefined;
  const esErrorType = esError?.type;
  const rootCauseType =
    Array.isArray(esError?.root_cause) && esError.root_cause[0]
      ? esError.root_cause[0].type
      : undefined;

  // 1. HTTP 409 (version conflict)
  if (
    statusCode === 409 ||
    esErrorType === 'version_conflict_engine_exception' ||
    rootCauseType === 'version_conflict_engine_exception'
  ) {
    throw Object.assign(
      new Error(
        `Document '${id}' in index '${table}' was modified by someone else since it was loaded. Refresh the row before retrying.`
      ),
      { code: 'ES_CONFLICT' }
    );
  }

  // 2. HTTP 404 with document_missing_exception or result === 'not_found'
  if (
    statusCode === 404 &&
    (esErrorType === 'document_missing_exception' ||
      rootCauseType === 'document_missing_exception' ||
      String(e?.message).includes('document_missing_exception') ||
      parsed?.result === 'not_found')
  ) {
    throw Object.assign(
      new Error(`Document '${id}' in index '${table}' was deleted since it was loaded.`),
      { code: 'ES_DOCUMENT_MISSING' }
    );
  }

  // 3. HTTP 400 with mapper_parsing_exception or any other ES error
  throw enrichEsError(err);
}

interface NestedDocument {
  [field: string]: unknown;
}

function isNestedDocument(value: unknown): value is NestedDocument {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const NUMERIC_TYPES = new Set([
  'long',
  'integer',
  'short',
  'byte',
  'double',
  'float',
  'half_float',
  'scaled_float',
  'unsigned_long'
]);

/**
 * A grid cell typed as text, read as the field's mapped type (1.6.0 UAT R-5: a new document saved `"20"` into an
 * integer field). A number beyond the safe integer range stays text, which Elasticsearch takes exactly; anything that
 * does not read as the type is left as it is, for Elasticsearch to accept or refuse.
 */
export function valueForMapping(value: unknown, type: string | undefined): unknown {
  if (typeof value !== 'string' || !type) return value;
  const trimmed = value.trim();
  if (NUMERIC_TYPES.has(type)) {
    if (trimmed === '' || !/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(trimmed)) return value;
    const number = Number(trimmed);
    const isExact = !Number.isInteger(number) || Number.isSafeInteger(number);
    return Number.isFinite(number) && isExact ? number : value;
  }
  if (type === 'boolean' && (trimmed === 'true' || trimmed === 'false')) return trimmed === 'true';
  return value;
}

/** The index's field types by dotted name; empty when the mapping cannot be read (the document goes as typed). */
async function mappedTypes(
  adapter: ElasticsearchAdapter,
  table: string
): Promise<Map<string, string>> {
  try {
    const columns = await adapter.getColumns('', table);
    return new Map(columns.map(column => [column.name, column.type]));
  } catch {
    // Writing still works without it; only text-to-number conversion is skipped.
    return new Map();
  }
}

function cleanAndUnflatten(
  values: Record<string, unknown>,
  types: ReadonlyMap<string, string> = new Map()
): {
  document: Record<string, unknown>;
  id?: string;
} {
  const document: NestedDocument = {};
  let customId: string | undefined;

  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith('_')) {
      if (key === '_id' && value !== null && value !== undefined && String(value).trim() !== '') {
        customId = String(value).trim();
      }
      continue;
    }

    if (value === undefined) continue;

    let parsedVal = valueForMapping(value, types.get(key));
    if (typeof parsedVal === 'string') {
      const trimmed = parsedVal.trim();
      if (
        (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
        (trimmed.startsWith('[') && trimmed.endsWith(']'))
      ) {
        try {
          parsedVal = JSON.parse(trimmed);
        } catch {
          // not valid JSON, keep as string
        }
      }
    }

    const parts = key.split('.');
    let current = document;
    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      const child = current[part];
      if (isNestedDocument(child)) {
        current = child;
      } else {
        const created: NestedDocument = {};
        current[part] = created;
        current = created;
      }
    }
    current[parts[parts.length - 1]] = parsedVal;
  }

  return { document, id: customId };
}

export const elasticsearchAdapterDmlMixin: ElasticsearchAdapterDmlMixin = {
  async updateRow(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number; seqNo?: number; primaryTerm?: number }> {
    if (pkValues._id === undefined || pkValues._id === null) {
      throw new Error(`Missing primary key '_id' for Elasticsearch update on index '${table}'.`);
    }
    if (typeof options?.seqNo !== 'number' || typeof options?.primaryTerm !== 'number') {
      throw Object.assign(
        new Error(
          'Cannot safely update this document without its current sequence number — the row needs to be reloaded before it can be edited.'
        ),
        { code: 'ES_MISSING_CONCURRENCY_TOKENS' }
      );
    }
    const id = String(pkValues._id);
    const client = this.requireClient();

    try {
      const { document: doc } = cleanAndUnflatten(columnValues, await mappedTypes(this, table));
      const res = await client.update({
        index: table,
        id,
        doc,
        refresh: 'wait_for',
        if_seq_no: options.seqNo,
        if_primary_term: options.primaryTerm
      });
      return { affectedRows: 1, seqNo: res._seq_no, primaryTerm: res._primary_term };
    } catch (err) {
      handleDmlError(err, id, table);
    }
  },

  async deleteRow(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    pkValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number }
  ): Promise<{ affectedRows: number }> {
    if (pkValues._id === undefined || pkValues._id === null) {
      throw new Error(`Missing primary key '_id' for Elasticsearch delete on index '${table}'.`);
    }
    if (typeof options?.seqNo !== 'number' || typeof options?.primaryTerm !== 'number') {
      throw Object.assign(
        new Error(
          'Cannot safely delete this document without its current sequence number — the row needs to be reloaded before it can be edited.'
        ),
        { code: 'ES_MISSING_CONCURRENCY_TOKENS' }
      );
    }
    const id = String(pkValues._id);
    const client = this.requireClient();

    try {
      await client.delete({
        index: table,
        id,
        refresh: 'wait_for',
        if_seq_no: options.seqNo,
        if_primary_term: options.primaryTerm
      });
      return { affectedRows: 1 };
    } catch (err) {
      handleDmlError(err, id, table);
    }
  },

  async insertRow(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    columnValues: Record<string, unknown>
  ): Promise<{
    affectedRows: number;
    insertId?: number | string;
    seqNo?: number;
    primaryTerm?: number;
  }> {
    const client = this.requireClient();
    try {
      const { document, id } = cleanAndUnflatten(columnValues, await mappedTypes(this, table));
      const indexParams: Parameters<typeof client.index>[0] = {
        index: table,
        document,
        refresh: 'wait_for'
      };
      if (id) {
        indexParams.id = id;
      }
      const res = await client.index(indexParams);
      return {
        affectedRows: 1,
        insertId: res._id,
        seqNo: res._seq_no,
        primaryTerm: res._primary_term
      };
    } catch (err) {
      throw enrichEsError(err);
    }
  },

  async buildEditabilityContext(
    this: ElasticsearchAdapter,
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext> {
    const tableKeys = new Set<string>();
    for (const f of fields) {
      if (f.orgTable && !f.isExpression) {
        tableKeys.add(f.orgTable);
      }
    }

    const tables: Record<string, TableEditContext> = {};

    for (const tbl of tableKeys) {
      const tableFields = fields.filter(f => f.orgTable === tbl);
      const fieldNames = new Set(tableFields.map(f => f.orgName || f.name));
      const hasSeqNo = fieldNames.has('_seq_no');
      const hasPrimaryTerm = fieldNames.has('_primary_term');
      const isEditable = hasSeqNo && hasPrimaryTerm;

      const dbName = databaseContext || this.clusterName || tableFields[0]?.database || tbl;

      tables[tbl] = {
        database: dbName,
        pkColumns: ['_id'],
        pkInResult: isEditable
      };
    }

    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = ctx?.pkColumns.includes(field.orgName) ?? false;
      const colName = field.orgName || field.name;
      if (
        colName === '_seq_no' ||
        colName === '_primary_term' ||
        colName === '_index' ||
        colName === '_score'
      ) {
        field.isEditable = false;
      } else {
        field.isEditable = ctx?.pkInResult ?? false;
      }
    }

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = false;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
