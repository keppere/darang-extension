import type { Client } from '@elastic/elasticsearch';
import { isJsonObject } from '@ext/dialect-elasticsearch/shared/exactJson';
import {
  queryParameter,
  withQueryParameter
} from '@ext/dialect-elasticsearch/shared/consoleRequest';
import type { EsHttpError } from './ElasticsearchAdapter.core';

/** The parts of a search that say how it is sorted. */
export interface SearchSort {
  querystring: string | undefined;
  body: Record<string, unknown> | undefined;
}

type Rename = (field: string) => string;

/** `sort` of a body: a field, `{ field: options }`, or a list of these. */
function renameInBody(sort: unknown, rename: Rename): unknown {
  if (typeof sort === 'string') return rename(sort);
  if (Array.isArray(sort)) return sort.map(entry => renameInBody(entry, rename));
  if (!isJsonObject(sort)) return sort;
  return Object.fromEntries(Object.entries(sort).map(([field, how]) => [rename(field), how]));
}

/** `sort` of a query string: `field:desc,other`. */
function renameInParameter(sort: string, rename: Rename): string {
  return sort
    .split(',')
    .map(entry => entry.replace(/^[^:]+/, rename))
    .join(',');
}

function renameSort({ querystring, body }: SearchSort, rename: Rename): SearchSort {
  const parameter = queryParameter(querystring, 'sort');
  return {
    querystring:
      parameter === undefined
        ? querystring
        : withQueryParameter(querystring, 'sort', renameInParameter(parameter, rename)),
    body: body && 'sort' in body ? { ...body, sort: renameInBody(body.sort, rename) } : body
  };
}

function isRefusedTextSort(err: unknown): boolean {
  const { statusCode, meta } = err as EsHttpError;
  return (
    (statusCode ?? meta?.statusCode) === 400 && /fielddata/i.test(JSON.stringify(meta?.body) ?? '')
  );
}

interface FieldCaps {
  fields?: Record<string, Record<string, { aggregatable?: boolean }>>;
}

/**
 * The server does not sort by a `text` field. For a search it refused for that, gives the same one sorted by the
 * `keyword` subfields, and which fields these are; `undefined` when the refusal is about something else.
 */
export async function sortByKeywordInstead(
  client: Client,
  index: string | undefined,
  search: SearchSort,
  refusal: unknown,
  signal: AbortSignal | undefined
): Promise<{ search: SearchSort; textFields: string[] } | undefined> {
  if (!isRefusedTextSort(refusal)) return undefined;
  const sorted = new Set<string>();
  renameSort(search, field => {
    sorted.add(field);
    return field;
  });
  if (sorted.size === 0) return undefined;

  const names = [...sorted].flatMap(field => [field, `${field}.keyword`]);
  const { fields = {} } = await client.transport
    .request<FieldCaps>(
      {
        method: 'GET',
        path: `${index ? `/${index}` : ''}/_field_caps`,
        querystring: { fields: names.join(',') }
      },
      { signal }
    )
    // A login may search and not read this. What the user has to see is why the search was refused.
    .catch((): FieldCaps => ({}));
  signal?.throwIfAborted();
  const textFields = [...sorted].filter(
    field => fields[field]?.text && fields[`${field}.keyword`]?.keyword?.aggregatable
  );
  if (textFields.length === 0) return undefined;
  const rename: Rename = field => (textFields.includes(field) ? `${field}.keyword` : field);
  return { search: renameSort(search, rename), textFields };
}
