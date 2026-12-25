import type { HttpBody, HttpField, HttpPart } from '@ext/http/shared/collection.types';
import { hasLiteralText } from '@ext/http/shared/variables';
import { parseBoundedJson } from './bounds';
import { isCredentialName } from './credentialNames';
import { replaceLiteralStretches, type SecretAllocator } from './secretAllocator';
import { isSpace, safeDecodeForm } from './textHelpers';

export interface MovedBodyResult {
  body: HttpBody | undefined;
  credentialsInBody: number;
}

interface JsonCredentialSpan {
  start: number;
  end: number;
  key: string;
  value: string;
}

type JsonContainer =
  | { kind: 'object'; state: 'key-or-end' | 'colon' | 'value' | 'comma-or-end'; key?: string }
  | { kind: 'array'; state: 'value-or-end' | 'comma-or-end' };

function scanJsonStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '"') return i + 1;
    i++;
  }
  return -1;
}

function finishJsonValue(stack: JsonContainer[]): void {
  const top = stack[stack.length - 1];
  if (!top) return;
  top.state = 'comma-or-end';
  if (top.kind === 'object') top.key = undefined;
}

function collectJsonCredentialSpans(text: string): JsonCredentialSpan[] | undefined {
  const spans: JsonCredentialSpan[] = [];
  const stack: JsonContainer[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (isSpace(ch)) {
      i++;
      continue;
    }
    const top = stack[stack.length - 1];
    if (ch === '{') {
      stack.push({ kind: 'object', state: 'key-or-end' });
      i++;
      continue;
    }
    if (ch === '[') {
      stack.push({ kind: 'array', state: 'value-or-end' });
      i++;
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      finishJsonValue(stack);
      i++;
      continue;
    }
    if (ch === ':') {
      if (top?.kind === 'object') top.state = 'value';
      i++;
      continue;
    }
    if (ch === ',') {
      if (top?.kind === 'object') top.state = 'key-or-end';
      else if (top?.kind === 'array') top.state = 'value-or-end';
      i++;
      continue;
    }
    if (ch === '"') {
      const end = scanJsonStringEnd(text, i);
      if (end === -1) return undefined;
      let decoded: unknown;
      try {
        decoded = JSON.parse(text.slice(i, end)) as unknown;
      } catch {
        return undefined;
      }
      if (typeof decoded !== 'string') return undefined;
      if (top?.kind === 'object' && top.state === 'key-or-end') {
        top.key = decoded;
        top.state = 'colon';
      } else {
        if (
          top?.kind === 'object' &&
          top.state === 'value' &&
          top.key !== undefined &&
          isCredentialName(top.key, decoded) &&
          hasLiteralText(decoded)
        ) {
          spans.push({ start: i, end, key: top.key, value: decoded });
        }
        finishJsonValue(stack);
      }
      i = end;
      continue;
    }
    while (
      i < text.length &&
      !isSpace(text[i]) &&
      text[i] !== ',' &&
      text[i] !== '}' &&
      text[i] !== ']'
    ) {
      i++;
    }
    finishJsonValue(stack);
  }

  return spans;
}

/** Replaces unquoted `{{var}}` placeholders outside JSON strings with `0` for read-only detection. */
function maskUnquotedTemplates(text: string): string {
  let out = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '"') {
      const end = scanJsonStringEnd(text, i);
      if (end === -1) return text;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (text[i] === '{' && text[i + 1] === '{') {
      const close = text.indexOf('}}', i + 2);
      if (close !== -1 && close - (i + 2) <= 200 && !/[{}\r\n]/.test(text.slice(i + 2, close))) {
        out += '0';
        i = close + 2;
        continue;
      }
    }
    out += text[i];
    i++;
  }
  return out;
}

function moveJsonBody(
  text: string,
  allocator: SecretAllocator
): { text: string; credentialsInBody: number } {
  const parsed = parseBoundedJson(text);
  if (!parsed.ok) {
    const masked = maskUnquotedTemplates(text);
    if (masked !== text && parseBoundedJson(masked).ok) {
      const found = collectJsonCredentialSpans(masked);
      return { text, credentialsInBody: found ? found.length : 0 };
    }
    return { text, credentialsInBody: 0 };
  }

  const spans = collectJsonCredentialSpans(text);
  if (!spans) return { text, credentialsInBody: 0 };
  if (spans.length === 0) return { text, credentialsInBody: 0 };

  let out = '';
  let cursor = 0;
  for (const span of spans) {
    const replaced = replaceLiteralStretches(span.value, span.key, allocator);
    out += text.slice(cursor, span.start) + JSON.stringify(replaced);
    cursor = span.end;
  }
  out += text.slice(cursor);

  if (!parseBoundedJson(out).ok) {
    return { text, credentialsInBody: spans.length };
  }
  return { text: out, credentialsInBody: 0 };
}

function countTextFormCredentials(text: string): number {
  const trimmed = text.trim();
  if (
    trimmed === '' ||
    trimmed.includes('\n') ||
    trimmed.includes('\r') ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[') ||
    trimmed.startsWith('<')
  ) {
    return 0;
  }
  let count = 0;
  let pairs = 0;
  for (const segment of trimmed.split('&')) {
    if (segment === '') continue;
    const eq = segment.indexOf('=');
    if (eq <= 0) return 0;
    const rawKey = segment.slice(0, eq);
    if (/\s/.test(rawKey)) return 0;
    const rawVal = segment.slice(eq + 1);
    pairs++;
    if (
      isCredentialName(safeDecodeForm(rawKey), safeDecodeForm(rawVal)) &&
      hasLiteralText(rawVal)
    ) {
      count++;
    }
  }
  return pairs > 0 ? count : 0;
}

function moveFormFields(fields: readonly HttpField[], allocator: SecretAllocator): HttpField[] {
  return fields.map(field => {
    if (!isCredentialName(field.name, field.value) || !hasLiteralText(field.value)) return field;
    return { ...field, value: replaceLiteralStretches(field.value, field.name, allocator) };
  });
}

function moveMultipartParts(parts: readonly HttpPart[], allocator: SecretAllocator): HttpPart[] {
  return parts.map(part => {
    if (
      part.kind !== 'text' ||
      !isCredentialName(part.name, part.value) ||
      !hasLiteralText(part.value)
    ) {
      return part;
    }
    return { ...part, value: replaceLiteralStretches(part.value, part.name, allocator) };
  });
}

/** Moves literal credentials out of form, multipart text and JSON bodies; notes uneditable bodies. */
export function moveBodySecrets(
  body: HttpBody | undefined,
  allocator: SecretAllocator
): MovedBodyResult {
  if (!body) return { body: undefined, credentialsInBody: 0 };
  switch (body.kind) {
    case 'form':
      return {
        body: { ...body, fields: moveFormFields(body.fields, allocator) },
        credentialsInBody: 0
      };
    case 'multipart':
      return {
        body: { ...body, parts: moveMultipartParts(body.parts, allocator) },
        credentialsInBody: 0
      };
    case 'json': {
      const moved = moveJsonBody(body.text, allocator);
      return {
        body: moved.text === body.text ? body : { ...body, text: moved.text },
        credentialsInBody: moved.credentialsInBody
      };
    }
    case 'text':
      return { body, credentialsInBody: countTextFormCredentials(body.text) };
    case 'file':
    case 'unsupported':
      return { body, credentialsInBody: 0 };
    default:
      return body satisfies never;
  }
}
