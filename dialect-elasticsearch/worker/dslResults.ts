import {
  isAggregation,
  isGenericBody,
  isSearchBody,
  type EsSearchBody
} from './ElasticsearchAdapter.core';
import type { FieldInfo } from '@shared/types/query.types';

type Row = Record<string, unknown>;

/** One grid of a response, and what the user has to know about it. */
export interface ResponseSet {
  rows: Row[];
  messages: string[];
  /** The hits of a search, of which there can be more than the response holds. */
  isDocuments?: boolean;
}

function isRecord(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const count = (n: number) => n.toLocaleString('en-US');

function hitRow(hit: unknown): Row {
  if (!isRecord(hit)) return { value: hit };
  const row: Row = {};
  for (const key of ['_id', '_index', '_routing', '_score', '_seq_no', '_primary_term']) {
    const value = hit[key];
    if (value !== undefined && (key !== '_score' || value !== null)) row[key] = value;
  }
  const [content, prefix] = isRecord(hit._source)
    ? [hit._source, '_source']
    : [hit.fields, 'fields'];
  if (isRecord(content)) {
    for (const [key, value] of Object.entries(content)) {
      row[key in row ? `${prefix}.${key}` : key] = value;
    }
  }
  return row;
}

function aggregationRows(aggregations: Row): Row[] {
  return Object.entries(aggregations).flatMap(([aggregation, value]) => {
    if (!isAggregation(value)) return [];
    return Array.isArray(value.buckets)
      ? value.buckets.map((bucket: Row) => ({ aggregation, ...bucket }))
      : [{ aggregation, ...value }];
  });
}

/** What the shown documents leave out: a part of the matches, or what a shard could not give. */
function partMessages(res: Row, shown: number, total: unknown, maxRows: number): string[] {
  const messages: string[] = [];
  const known = isRecord(total) ? total.value : total;
  if (typeof known === 'number' && known > shown && shown < maxRows) {
    const isLowerBound = isRecord(total) && total.relation === 'gte';
    messages.push(
      `This is ${count(shown)} of ${isLowerBound ? 'at least ' : ''}${count(known)} documents. ` +
        'Set "size" in the request for more, and "from" for the next ones.'
    );
  }
  if (res.timed_out === true) {
    messages.push('The search ran out of time: documents may be missing.');
  }
  const shards = isRecord(res._shards) ? res._shards : {};
  if (typeof shards.failed === 'number' && shards.failed > 0) {
    const [failure] = Array.isArray(shards.failures) ? (shards.failures as unknown[]) : [];
    const reason = isRecord(failure) ? errorReason(failure.reason) : undefined;
    messages.push(
      `${count(shards.failed)} of ${String(shards.total)} shards failed: documents may be missing.` +
        (reason ? ` ${reason}` : '')
    );
  }
  return messages;
}

function errorReason(error: unknown): string | undefined {
  if (typeof error === 'string') return error;
  if (!isRecord(error)) return undefined;
  const { type, reason } = error;
  return (
    [typeof type === 'string' ? `[${type}]` : '', typeof reason === 'string' ? reason : '']
      .join(' ')
      .trim() || undefined
  );
}

/** The hits of a search, then its aggregations; only these when there are no hits. */
function searchSets(res: Row, maxRows: number): ResponseSet[] {
  const body: EsSearchBody = isSearchBody(res) ? res : {};
  const hits = body.hits?.hits ?? [];
  const groups = aggregationRows(body.aggregations ?? {});
  const documents: ResponseSet = {
    rows: hits.map(hitRow),
    isDocuments: true,
    messages:
      hits.length === 0 && groups.length > 0
        ? []
        : partMessages(res, hits.length, body.hits?.total, maxRows)
  };
  if (groups.length === 0) return [documents];
  const aggregations: ResponseSet = { rows: groups, messages: [] };
  return hits.length === 0 ? [aggregations] : [documents, aggregations];
}

function isSearchAnswer(res: unknown): res is Row {
  if (!isRecord(res)) return false;
  return isRecord(res.aggregations) || (isRecord(res.hits) && Array.isArray(res.hits.hits));
}

/**
 * Every other API has its own response shape: `_bulk` returns `items[]`, `_cat/*?format=json` a bare array, most others
 * one object. An array becomes one row per element, an object one row.
 */
function genericRows(res: unknown): Row[] {
  const items = isGenericBody(res) ? res.items : undefined;
  if (Array.isArray(items)) {
    // `items` of another endpoint than `_bulk` need not hold one action each.
    return items.map((item: unknown) => {
      if (!isRecord(item)) return { value: item };
      const [action, detail] = Object.entries(item)[0] ?? [];
      return isRecord(detail) ? { action, ...detail } : { action, value: detail };
    });
  }
  if (Array.isArray(res)) {
    return res.map((element: unknown) => (isRecord(element) ? element : { value: element }));
  }
  if (isRecord(res)) return [res];
  return res === undefined || res === null ? [] : [{ value: res }];
}

function msearchSets(responses: readonly unknown[], maxRows: number): ResponseSet[] {
  return responses.flatMap((response, at) => {
    if (isRecord(response) && response.error !== undefined) {
      const reason = errorReason(response.error) ?? 'no reason given';
      return [
        {
          rows: [{ status: response.status, error: response.error }],
          messages: [`Search ${at + 1} of ${responses.length} failed: ${reason}`]
        }
      ];
    }
    const sets = isSearchAnswer(response)
      ? searchSets(response, maxRows)
      : [{ rows: genericRows(response), messages: [] }];
    return sets.map(({ rows, messages }) => ({
      rows,
      messages: [`Search ${at + 1} of ${responses.length}.`, ...messages]
    }));
  });
}

/**
 * The grids of a response. There is always one. Of a set with more than `maxRows` the caller cuts the rest off and says
 * so itself (`truncated`).
 */
export function responseSets(res: unknown, maxRows = Infinity): ResponseSet[] {
  if (isRecord(res) && Array.isArray(res.responses) && res.responses.length > 0) {
    return msearchSets(res.responses, maxRows);
  }
  return isSearchAnswer(res)
    ? searchSets(res, maxRows)
    : [{ rows: genericRows(res), messages: [] }];
}

export function buildFieldsFromRows(
  rows: Record<string, unknown>[],
  orgTable: string,
  database: string
): FieldInfo[] {
  const fieldMap = new Map<string, string>();
  for (const r of rows) {
    for (const [k, v] of Object.entries(r)) {
      if (!fieldMap.has(k)) {
        if (v !== null && typeof v === 'object') {
          fieldMap.set(k, 'json');
        } else if (typeof v === 'number') {
          fieldMap.set(k, Number.isInteger(v) ? 'integer' : 'float');
        } else if (typeof v === 'boolean') {
          fieldMap.set(k, 'boolean');
        } else {
          fieldMap.set(k, 'text');
        }
      } else if (fieldMap.get(k) !== 'json' && v !== null && typeof v === 'object') {
        fieldMap.set(k, 'json');
      }
    }
  }
  return Array.from(fieldMap.entries()).map(([name, type]) => ({
    name,
    type,
    nullable: true,
    orgName: name,
    orgTable,
    database
  }));
}
