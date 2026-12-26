import { parseTemplate } from '@ext/http/shared/variables';
import type { CodeHeader } from './types';

export const PLACEHOLDER_FILE_PATH = 'path/to/file';
export const PLACEHOLDER_FILE_NAME = 'file';

export const isContentTypeHeader = (name: string): boolean =>
  name.trim().toLowerCase() === 'content-type';

export const hasNonAscii = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true;
  }
  return false;
};

/** A `{{name}}` stands for a text that is not known here. */
export const mayHoldNonAscii = (text: string): boolean =>
  hasNonAscii(text) || parseTemplate(text).some(({ kind }) => kind === 'variable');

export const hasRepeatedHeader = (headers: readonly CodeHeader[]): boolean => {
  const seen = new Set<string>();
  for (const header of headers) {
    const key = header.name.toLowerCase();
    if (seen.has(key)) return true;
    seen.add(key);
  }
  return false;
};

/** Escapes a multipart field name for `Content-Disposition: form-data; name="..."`. */
export const escapeDispositionName = (name: string): string =>
  name.replace(/\r\n|\r|\n/g, '%0D%0A').replaceAll('"', '%22');

export function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

export function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

export function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isHighSurrogate(code)) {
      if (i + 1 >= text.length || !isLowSurrogate(text.charCodeAt(i + 1))) return true;
      i++;
    } else if (isLowSurrogate(code)) {
      return true;
    }
  }
  return false;
}

/** Shared guard for multi-line string forms that cannot safely carry CR, controls, line separators or lone surrogates. */
export function isSafeMultilineBase(text: string): boolean {
  if (!text.includes('\n') || text.includes('\r')) return false;
  if (text.includes('\u2028') || text.includes('\u2029')) return false;
  if (hasLoneSurrogate(text)) return false;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x09 || code === 0x0a) continue;
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

export function toHex(value: number, width: number): string {
  return value.toString(16).padStart(width, '0');
}

/** Escapes characters inside a double-quoted literal using a language-specific control-char escape. */
export function escapeQuotedString(
  value: string,
  escapeControl: (code: number) => string,
  escapeLoneSurrogate: (code: number) => string,
  extraEscapes?: Readonly<Record<number, string>>
): string {
  let out = '"';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (isHighSurrogate(code)) {
      if (i + 1 < value.length && isLowSurrogate(value.charCodeAt(i + 1))) {
        out += value.slice(i, i + 2);
        i++;
      } else {
        out += escapeLoneSurrogate(code);
      }
      continue;
    }
    if (isLowSurrogate(code)) {
      out += escapeLoneSurrogate(code);
      continue;
    }
    if (code === 0x5c) out += '\\\\';
    else if (code === 0x22) out += '\\"';
    else if (code === 0x08) out += '\\b';
    else if (code === 0x09) out += '\\t';
    else if (code === 0x0a) out += '\\n';
    else if (code === 0x0c) out += '\\f';
    else if (code === 0x0d) out += '\\r';
    else if (extraEscapes && extraEscapes[code] !== undefined) out += extraEscapes[code];
    else if (code < 0x20 || code === 0x7f) out += escapeControl(code);
    else if (code === 0x2028) out += '\\u2028';
    else if (code === 0x2029) out += '\\u2029';
    else out += value[i];
  }
  return `${out}"`;
}
