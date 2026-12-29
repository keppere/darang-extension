// ──────────────────────────────────────────────
// ElasticsearchAdapter — Row mutation (updateRow, deleteRow, insertRow).
// Implements optimistic concurrency control via _seq_no and _primary_term
// conditional writes on index documents.
// ──────────────────────────────────────────────

import type { Readable } from 'node:stream';
import { text as streamText } from 'node:stream/consumers';
import type { Client } from '@elastic/elasticsearch';
import type { FieldInfo, EditabilityContext, TableEditContext } from '@shared/types/query.types';
import type { ElasticsearchAdapter } from './ElasticsearchAdapter';
import { isJsonObject, parseExactJson } from '@ext/dialect-elasticsearch/shared/exactJson';
import { enrichEsError, type EsHttpError } from './ElasticsearchAdapter.core';
import { applyChanges, METADATA_COLUMNS, newDocument, type FieldTypes } from './documentEdit';

export interface ElasticsearchAdapterDmlMixin {
  updateRow(
    database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number; originalValues?: Record<string, unknown> }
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
    row?: Record<string, unknown>;
  }>;
  buildEditabilityContext(
    fields: FieldInfo[],
    databaseContext?: string
  ): Promise<EditabilityContext>;
}

function statusOf(err: unknown): number | undefined {
  const e = err as EsHttpError | undefined;
  return e?.statusCode ?? e?.meta?.statusCode;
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

  // 2. HTTP 404 for a document: `document_missing_exception`, `result: 'not_found'` or, for a read, `found: false`
  if (
    statusCode === 404 &&
    (esErrorType === 'document_missing_exception' ||
      rootCauseType === 'document_missing_exception' ||
      String(e?.message).includes('document_missing_exception') ||
      parsed?.result === 'not_found' ||
      parsed?.found === false)
  ) {
    throw Object.assign(
      new Error(`Document '${id}' in index '${table}' was deleted since it was loaded.`),
      { code: 'ES_DOCUMENT_MISSING' }
    );
  }

  // 3. HTTP 400 with mapper_parsing_exception or any other ES error
  throw enrichEsError(err);
}

/** The index's field types by dotted name; empty when the mapping cannot be read (the document goes as typed). */
async function mappedTypes(adapter: ElasticsearchAdapter, table: string): Promise<FieldTypes> {
  try {
    const columns = await adapter.getColumns('', table);
    return new Map(columns.map(column => [column.name, column.type]));
  } catch {
    // Writing still works without it; only the conversion of typed text is skipped.
    return new Map();
  }
}

/** What a document row says about the place of its document. A search over several indexes has rows of each. */
function documentAddress(table: string, keys: Record<string, unknown>) {
  const text = (value: unknown) =>
    value === undefined || value === null || value === '' ? undefined : String(value);
  return { index: text(keys._index) ?? table, routing: text(keys._routing) };
}

interface StoredDocument {
  source: Record<string, unknown>;
  seqNo: number;
  primaryTerm: number;
}

/** Reads a document with its numbers as they are written. The client's own parser would round them. */
async function readStored(
  client: Client,
  address: { index: string; id: string; routing?: string }
): Promise<StoredDocument> {
  const { body, statusCode } = await client.get(address, { asStream: true, meta: true });
  const text = await streamText(body as unknown as Readable);
  const answer = parseExactJson(text);
  if (statusCode !== null && statusCode !== undefined && statusCode >= 400) {
    throw Object.assign(new Error(`Elasticsearch answered with status ${statusCode}.`), {
      statusCode,
      body: text
    });
  }
  if (!isJsonObject(answer) || !isJsonObject(answer._source)) {
    throw new Error(
      `The index "${address.index}" does not keep the source of its documents, so this one cannot be changed.`
    );
  }
  return {
    source: answer._source,
    seqNo: Number(answer._seq_no),
    primaryTerm: Number(answer._primary_term)
  };
}

export const elasticsearchAdapterDmlMixin: ElasticsearchAdapterDmlMixin = {
  async updateRow(
    this: ElasticsearchAdapter,
    _database: string,
    table: string,
    pkValues: Record<string, unknown>,
    columnValues: Record<string, unknown>,
    options?: { seqNo?: number; primaryTerm?: number; originalValues?: Record<string, unknown> }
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

    const address = { ...documentAddress(table, pkValues), id };
    try {
      // The whole document goes back: a partial one is merged into objects, so a key could not be removed.
      const stored = await readStored(client, address);
      const types = await mappedTypes(this, address.index);
      applyChanges(stored.source, columnValues, types, options.originalValues);
      const res = await client.index({
        ...address,
        document: stored.source,
        refresh: 'wait_for',
        // The default pipeline is for new documents.
        pipeline: '_none',
        if_seq_no: options.seqNo,
        if_primary_term: options.primaryTerm
      });
      return { affectedRows: 1, seqNo: res._seq_no, primaryTerm: res._primary_term };
    } catch (err) {
      handleDmlError(err, id, address.index);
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

    const address = { ...documentAddress(table, pkValues), id };
    try {
      await client.delete({
        ...address,
        refresh: 'wait_for',
        if_seq_no: options.seqNo,
        if_primary_term: options.primaryTerm
      });
      return { affectedRows: 1 };
    } catch (err) {
      handleDmlError(err, id, address.index);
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
    row?: Record<string, unknown>;
  }> {
    const client = this.requireClient();
    const typedId = columnValues._id;
    const id = typedId === null || typedId === undefined ? '' : String(typedId).trim();
    try {
      const res = await client.index({
        index: table,
        document: newDocument(columnValues, await mappedTypes(this, table)),
        routing: documentAddress(table, columnValues).routing,
        ...(id !== '' && { id }),
        // Without it a taken id replaces the document that has it.
        op_type: 'create',
        refresh: 'wait_for'
      });
      return {
        affectedRows: 1,
        insertId: res._id,
        seqNo: res._seq_no,
        primaryTerm: res._primary_term,
        // A copied document names the index it was read from, and an alias writes to one of its own.
        row: { _index: res._index }
      };
    } catch (err) {
      if (id !== '' && statusOf(err) === 409) {
        throw new Error(`The index "${table}" already has a document with the _id "${id}".`, {
          cause: err
        });
      }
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
      const isEditable = fieldNames.has('_id') && hasSeqNo && hasPrimaryTerm;

      const dbName = databaseContext || this.clusterName || tableFields[0]?.database || tbl;

      tables[tbl] = {
        database: dbName,
        // A search may cover several indexes, and a routed document is found only with its routing.
        pkColumns: ['_id', '_index', '_routing'].filter(name => fieldNames.has(name)),
        pkInResult: isEditable
      };
    }

    for (const field of fields) {
      if (field.isExpression || !field.orgTable || !field.orgName) {
        field.isEditable = false;
        continue;
      }
      const ctx = tables[field.orgTable];
      field.isPrimaryKey = field.orgName === '_id';
      // The `_id` of a stored document is fixed; a new row takes one all the same.
      field.isEditable = !METADATA_COLUMNS.has(field.orgName) && (ctx?.pkInResult ?? false);
    }

    const canEdit = fields.some(f => f.isEditable === true);
    const canInsert = Object.values(tables).some(t => t.pkInResult);
    const isJoinQuery = false;

    return { canEdit, canInsert, isJoinQuery, tables };
  }
};
