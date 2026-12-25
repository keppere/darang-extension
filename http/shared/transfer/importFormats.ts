import { isRecord } from '@shared/utils/guards';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { checkByteLimit, parseBoundedJson, type BoundedJsonResult } from './bounds';
import type { ImportedEnvironment, ImportNote } from './importResult';
import { looksLikeCurl } from './looksLikeCurl';
import { parseCurl } from './parseCurl';
import { readCollectionRoot } from './readCollectionJson';
import { readEnvironmentRoot } from './readEnvironmentJson';
import { looksLikeOpenApi, readOpenApi } from './readOpenApi';
import { splitUrlQueryAndFragment } from './textHelpers';

/** A server the file names: an environment can start from it. */
export interface OfferedEnvironment extends ImportedEnvironment {
  baseUrl: string;
}

interface DraftBase {
  name: string;
  /** One with an empty value is a credential the file only asks for. */
  secrets: SecretValue[];
  notes: ImportNote[];
}

/** What a file or a pasted text holds, before anything is saved. It holds secret values: it stays out of the window. */
export type ImportDraft = DraftBase &
  (
    | { kind: 'collection'; collection: HttpCollection; environments: OfferedEnvironment[] }
    | { kind: 'request'; request: HttpRequestTemplate }
    | { kind: 'environment'; environment: ImportedEnvironment }
  );

export type ReadDraft = { ok: true; draft: ImportDraft } | { ok: false; message: string };

interface ImportSource {
  text: string;
  /** The text as JSON, for the formats that are JSON. */
  json: BoundedJsonResult;
}

interface ImportFormat {
  label: string;
  /** By the shape of the content: a file's name says nothing. */
  matches(source: ImportSource): boolean;
  read(source: ImportSource): ReadDraft;
}

const isJson = ({ json }: ImportSource, test: (root: Record<string, unknown>) => boolean) =>
  json.ok && isRecord(json.value) && test(json.value);

/** `GET /users/1`, or the host of an address without a path. */
export function requestNameOf({ method, url }: HttpRequestTemplate): string {
  const address = splitUrlQueryAndFragment(url).beforeQuery.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
  const slash = address.indexOf('/');
  const path = slash === -1 ? '' : address.slice(slash);
  const shown = path === '' || path === '/' ? address.replace(/^[^/]*@|\/$/g, '') : path;
  return `${method} ${shown}`.slice(0, 120);
}

/** The formats Darang reads, in the order they are tried. A new one is a new row. */
export const IMPORT_FORMATS: readonly ImportFormat[] = [
  {
    label: 'cURL command',
    matches: ({ text }) => looksLikeCurl(text),
    read({ text }) {
      const result = parseCurl(text);
      if (!result.ok) return result;
      const { request, secrets, notes } = result;
      return {
        ok: true,
        draft: { kind: 'request', name: requestNameOf(request), request, secrets, notes }
      };
    }
  },
  {
    label: 'Collection JSON v2.1',
    matches: source =>
      isJson(
        source,
        ({ info, item }) => isRecord(info) && (Array.isArray(item) || 'schema' in info)
      ),
    read({ json }) {
      if (!json.ok) return json;
      const result = readCollectionRoot(json.value);
      if (!result.ok) return result;
      const { collection, secrets, notes } = result;
      const name = result.name || 'Imported collection';
      return {
        ok: true,
        draft: { kind: 'collection', name, collection, environments: [], secrets, notes }
      };
    }
  },
  {
    label: 'Environment JSON',
    matches: source => isJson(source, ({ values }) => Array.isArray(values)),
    read({ json }) {
      if (!json.ok) return json;
      const result = readEnvironmentRoot(json.value);
      if (!result.ok) return result;
      const { environment, secrets, notes } = result;
      return {
        ok: true,
        draft: { kind: 'environment', name: environment.name, environment, secrets, notes }
      };
    }
  },
  {
    label: 'OpenAPI 3 (JSON or YAML)',
    matches: ({ text }) => looksLikeOpenApi(text),
    read({ text }) {
      const result = readOpenApi(text);
      if (!result.ok) return result;
      const { collection, environments, secrets, notes } = result;
      const name = result.name || 'Imported API';
      return {
        ok: true,
        draft: { kind: 'collection', name, collection, environments, secrets, notes }
      };
    }
  }
];

/** Reads a text in whatever format it turns out to be. */
export function readImport(input: string): ReadDraft {
  // Many Windows programs start a file with a byte order mark.
  const text = input.replace(/^\uFEFF/, '');
  if (text.trim() === '') return { ok: false, message: 'There is nothing in it to import.' };
  const sizeProblem = checkByteLimit(text);
  if (sizeProblem) return { ok: false, message: sizeProblem };
  const source: ImportSource = { text, json: parseBoundedJson(text) };
  const format = IMPORT_FORMATS.find(({ matches }) => matches(source));
  if (format) return format.read(source);
  if (/^\s*[[{]/.test(text) && !source.json.ok) return source.json;
  const labels = IMPORT_FORMATS.map(({ label }) => label).join(', ');
  return { ok: false, message: `Darang does not know this format. It reads: ${labels}.` };
}
