import { isRecord } from '@shared/utils/guards';
import { encodeUrlValue } from '@ext/http/shared/percentEncoding';
import { parseTemplate } from '@ext/http/shared/variables';

export const isSpace = (ch: string): boolean =>
  ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';

export const isVarStart = (ch: string): boolean =>
  (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';

export const isVarChar = (ch: string): boolean => isVarStart(ch) || (ch >= '0' && ch <= '9');

export function readScalarText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export function readDescription(value: unknown): string | undefined {
  if (typeof value === 'string') return value !== '' ? value : undefined;
  if (isRecord(value) && typeof value.content === 'string' && value.content !== '') {
    return value.content;
  }
  return undefined;
}

/** Decodes valid `%XX` runs without throwing or mangling `+` or stray `%`. */
export function safeDecodePercent(text: string): string {
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

/** Decodes `application/x-www-form-urlencoded` text (`+` as space, `%XX` as UTF-8). */
export function safeDecodeForm(text: string): string {
  return safeDecodePercent(text.replaceAll('+', ' '));
}

export interface SplitUrlParts {
  /** Everything before `?` (or before `#` when there is no query). */
  beforeQuery: string;
  /** Query string without `?`, or `undefined` when no `?` precedes `#`. */
  query?: string;
  /** Fragment including leading `#`, or `''` when absent. */
  fragment: string;
}

/** Splits a URL into base, query, and fragment; any `?` after `#` stays inside the fragment. */
export function splitUrlQueryAndFragment(url: string): SplitUrlParts {
  const hashIdx = url.indexOf('#');
  const withoutHash = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const fragment = hashIdx === -1 ? '' : url.slice(hashIdx);
  const queryIdx = withoutHash.indexOf('?');
  if (queryIdx === -1) return { beforeQuery: withoutHash, fragment };
  return {
    beforeQuery: withoutHash.slice(0, queryIdx),
    query: withoutHash.slice(queryIdx + 1),
    fragment
  };
}

/** Percent-encodes literal stretches of a query name or value while preserving `{{references}}`. */
export function encodeTemplateQueryPart(template: string): string {
  return parseTemplate(template)
    .map(part => (part.kind === 'variable' ? `{{${part.name}}}` : encodeUrlValue(part.text)))
    .join('');
}
