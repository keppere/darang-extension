import { isRecord } from '@shared/utils/guards';
import { isSpace } from './textHelpers';

const MAX_SNIFF_CHARS = 2 * 1024 * 1024;
const OPENAPI_VERSION_RE = /^3\.[01]\.\d+(?:[-+][A-Za-z0-9.-]+)?$/;
const YAML_ROOT_KEY_RE =
  /^(?:openapi|swagger|'openapi'|"openapi"|'swagger'|"swagger")[ \t]*:[ \t]*(.*)$/;
const MEDIA_TYPE_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+\/[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const MEDIA_TYPE_PARAM_RE =
  /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+=(?:[!#$%&'*+\-.^_`|~0-9A-Za-z]+|"(?:[^"\\{}]|\\.)*")$/;

/** True when `raw` is a valid `type/subtype` media type with optional safe parameters. */
export function isValidMediaType(raw: string): boolean {
  const parts = raw.split(';');
  const base = parts[0].trim();
  if (!MEDIA_TYPE_TOKEN_RE.test(base)) return false;
  for (let i = 1; i < parts.length; i++) {
    const param = parts[i].trim();
    if (param === '') continue;
    if (!MEDIA_TYPE_PARAM_RE.test(param)) return false;
  }
  return true;
}

/** Preserves the author's exact numeric spelling for large integers and trailing-zero decimals. */
export class RawNumber {
  constructor(
    readonly raw: string,
    readonly value: number
  ) {}
}

export const isRawNumber = (value: unknown): value is RawNumber => value instanceof RawNumber;

export const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && !isRawNumber(value);

export function readOpenApiScalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (isRawNumber(value)) return value.raw;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Breaks literal `{{` runs in plain-text fields so they are never expanded as template variables. */
export const neutralizeTemplateBraces = (text: string): string => text.replace(/\{(?=\{)/g, '{ ');

/** Percent-encodes literal braces in URL text outside OpenAPI `{var}` placeholders. */
export const neutralizeUrlBraces = (text: string): string =>
  text.replace(/\{/g, '%7B').replace(/\}/g, '%7D');

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** Skips a quoted string; when `yamlSingleQuote` is true, `''` escapes quotes instead of `\`. */
export function skipQuotedString(
  text: string,
  start: number,
  limit: number,
  yamlSingleQuote = false
): number {
  const quote = text.charCodeAt(start);
  let i = start + 1;
  while (i < limit) {
    const ch = text.charCodeAt(i);
    if (yamlSingleQuote && quote === 39) {
      if (ch === 39) {
        if (i + 1 < limit && text.charCodeAt(i + 1) === 39) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
      continue;
    }
    if (ch === 92) {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    i++;
  }
  return limit;
}

function sniffBraceObject(text: string): boolean {
  const limit = Math.min(text.length, MAX_SNIFF_CHARS);
  let depth = 0;
  let i = 0;
  let expectKey = false;
  while (i < limit) {
    const ch = text[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }
    if (ch === '#') {
      const nl = text.indexOf('\n', i + 1);
      i = nl === -1 || nl > limit ? limit : nl + 1;
      continue;
    }
    if (ch === '{') {
      depth++;
      expectKey = depth === 1;
      i++;
      continue;
    }
    if (ch === '}') {
      depth--;
      if (depth <= 0) return false;
      expectKey = false;
      i++;
      continue;
    }
    if (ch === '[') {
      depth++;
      expectKey = false;
      i++;
      continue;
    }
    if (ch === ']') {
      depth--;
      expectKey = false;
      i++;
      continue;
    }
    if (ch === ',') {
      expectKey = depth === 1;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const end = skipQuotedString(text, i, limit, ch === "'");
      if (depth === 1 && expectKey) {
        const key = text.slice(i + 1, end - 1);
        if (key === 'openapi' || key === 'swagger') {
          let next = end;
          while (next < limit && isSpace(text[next])) next++;
          if (text[next] === ':') return true;
        }
        expectKey = false;
      }
      i = end;
      continue;
    }
    if (depth === 1 && expectKey) {
      const rest = text.slice(i, Math.min(limit, i + 12));
      if (/^(?:openapi|swagger)[ \t]*:/.test(rest)) return true;
      expectKey = false;
    }
    i++;
  }
  return false;
}

function hasIndentedValueNextLine(text: string, start: number, limit: number): boolean {
  let pos = start;
  while (pos < limit) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 || nl > limit ? limit : nl;
    let p = pos;
    while (p < lineEnd && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
    const rawEnd = lineEnd > p && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    if (p < rawEnd && text.charCodeAt(p) !== 35) {
      return p > pos;
    }
    if (nl === -1 || nl >= limit) return false;
    pos = nl + 1;
  }
  return false;
}

function sniffYamlLines(text: string): boolean {
  const limit = Math.min(text.length, MAX_SNIFF_CHARS * 4);
  let pos = 0;
  let sawContent = false;
  while (pos < limit) {
    const nl = text.indexOf('\n', pos);
    const lineEnd = nl === -1 || nl > limit ? limit : nl;
    const rawEnd = lineEnd > pos && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd;
    if (rawEnd > pos) {
      const first = text.charCodeAt(pos);
      if (first !== 32 && first !== 9 && first !== 35 && first !== 37) {
        const head = text.slice(pos, Math.min(rawEnd, pos + 32));
        if (head === '---' || head.startsWith('--- ') || head.startsWith('---\t')) {
          if (sawContent) return false;
        } else if (head === '...') {
          if (sawContent) return false;
        } else {
          sawContent = true;
          const match = YAML_ROOT_KEY_RE.exec(head);
          if (match) {
            const rest = match[1];
            if (rest !== '' && !rest.startsWith('#')) return true;
            if (rest === '' && nl !== -1 && hasIndentedValueNextLine(text, nl + 1, limit)) {
              return true;
            }
          }
        }
      }
    }
    if (nl === -1 || nl >= limit) break;
    pos = nl + 1;
  }
  return false;
}

/** Cheap, bounded check for whether text appears to be an OpenAPI or Swagger document. */
export function looksLikeOpenApi(text: string): boolean {
  if (typeof text !== 'string') return false;
  const source = stripBom(text);
  let i = 0;
  while (i < source.length && isSpace(source[i])) i++;
  if (i >= source.length) return false;
  const first = source[i];
  if (first === '[') return false;
  if (first === '{') return sniffBraceObject(source.slice(i));
  return sniffYamlLines(source);
}

/** Returns an error message if the document is not OpenAPI 3.0.x or 3.1.x. */
export function checkOpenApiVersion(root: Record<string, unknown>): string | undefined {
  if (Object.hasOwn(root, 'openapi') && root.openapi !== undefined) {
    const version = readOpenApiScalar(root.openapi).trim();
    if (OPENAPI_VERSION_RE.test(version)) return undefined;
    return `OpenAPI version "${version || 'unknown'}" is not supported; only OpenAPI 3.0.x and 3.1.x are supported.`;
  }
  if (Object.hasOwn(root, 'swagger') && root.swagger !== undefined) {
    const version = readOpenApiScalar(root.swagger).trim();
    return `Swagger ${version || '2.0'} is not supported; only OpenAPI 3.0.x and 3.1.x are supported.`;
  }
  return 'The input is not an OpenAPI document; only OpenAPI 3.0.x and 3.1.x are supported.';
}
