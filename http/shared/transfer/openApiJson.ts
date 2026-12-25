import { utf8ByteLength } from '@shared/utils/utf8Size';
import { UNSAFE_KEYS } from './bounds';
import { isCredentialName } from './credentialNames';
import { truncateNeutralizedUtf8, truncateUtf8 } from './openApiLimits';
import { isPlainObject, neutralizeTemplateBraces, RawNumber } from './openApiSniff';

export const MAX_BODY_BYTES = 200 * 1024;
export const MAX_BODY_VALUES = 2_000;
const MAX_JSON_DEPTH = 64;

const escapeJsonBraces = (raw: string): string => raw.replace(/\{(?=\{)/g, '\\u007b');

/** Exact closing indentation + bracket bytes for `openDepth` nested JSON containers. */
const closingReserve = (openDepth: number): number => openDepth * (openDepth + 1);

function encodeJsonStringValue(text: string, forCredentialKey: boolean, maxBytes: number): string {
  if (maxBytes <= 2) return '""';
  const prepared = forCredentialKey
    ? truncateNeutralizedUtf8(text, maxBytes - 2, neutralizeTemplateBraces)
    : truncateUtf8(text, maxBytes - 2);
  const encode = (str: string): string => {
    const raw = JSON.stringify(str);
    return forCredentialKey ? raw : escapeJsonBraces(raw);
  };
  const encoded = encode(prepared);
  if (utf8ByteLength(encoded) <= maxBytes) return encoded;
  let lo = 0;
  let hi = prepared.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    let cut = mid;
    if (
      cut > 0 &&
      prepared.charCodeAt(cut - 1) >= 0xd800 &&
      prepared.charCodeAt(cut - 1) <= 0xdbff
    ) {
      cut--;
    }
    if (utf8ByteLength(encode(prepared.slice(0, cut))) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  let end = lo;
  if (end > 0 && prepared.charCodeAt(end - 1) >= 0xd800 && prepared.charCodeAt(end - 1) <= 0xdbff) {
    end--;
  }
  return encode(prepared.slice(0, end));
}

function encodeJsonKey(key: string): string {
  return escapeJsonBraces(JSON.stringify(key));
}

type JsonEmitFrame =
  | { kind: 'value'; value: unknown; depth: number; parentKey?: string }
  | { kind: 'array'; items: unknown[]; index: number; emitted: number; depth: number }
  | {
      kind: 'object';
      record: Record<string, unknown>;
      keys: string[];
      index: number;
      emitted: number;
      depth: number;
    };

interface JsonEmitState {
  chunks: string[];
  bytes: number;
  values: number;
  openDepth: number;
  maxBytes: number;
  maxValues: number;
  stack: JsonEmitFrame[];
}

function pushChunk(state: JsonEmitState, text: string): void {
  state.chunks.push(text);
  state.bytes += utf8ByteLength(text);
}

function emitJsonValue(
  frame: Extract<JsonEmitFrame, { kind: 'value' }>,
  state: JsonEmitState
): void {
  state.values++;
  const { value, depth, parentKey } = frame;
  const reserve = closingReserve(state.openDepth);
  if (value === null || value === undefined) {
    pushChunk(state, 'null');
  } else if (typeof value === 'boolean') {
    pushChunk(state, value ? 'true' : 'false');
  } else if (value instanceof RawNumber) {
    if (state.bytes + utf8ByteLength(value.raw) + reserve > state.maxBytes) {
      pushChunk(state, 'null');
    } else {
      pushChunk(state, value.raw);
    }
  } else if (typeof value === 'number') {
    pushChunk(state, Number.isFinite(value) ? String(value) : 'null');
  } else if (typeof value === 'string') {
    const isCred = parentKey !== undefined && isCredentialName(parentKey, value);
    const budget = Math.max(2, state.maxBytes - state.bytes - reserve);
    pushChunk(state, encodeJsonStringValue(value, isCred, budget));
  } else if (Array.isArray(value)) {
    if (value.length === 0 || depth >= MAX_JSON_DEPTH || state.values >= state.maxValues) {
      pushChunk(state, '[]');
    } else {
      pushChunk(state, '[');
      state.openDepth++;
      state.stack.push({ kind: 'array', items: value, index: 0, emitted: 0, depth: depth + 1 });
    }
  } else if (isPlainObject(value)) {
    const keys = Object.keys(value).filter(k => !UNSAFE_KEYS.has(k) && Object.hasOwn(value, k));
    if (keys.length === 0 || depth >= MAX_JSON_DEPTH || state.values >= state.maxValues) {
      pushChunk(state, '{}');
    } else {
      pushChunk(state, '{');
      state.openDepth++;
      state.stack.push({
        kind: 'object',
        record: value,
        keys,
        index: 0,
        emitted: 0,
        depth: depth + 1
      });
    }
  } else {
    pushChunk(state, 'null');
  }
}

/** Iteratively serializes a value to valid pretty JSON within byte and value limits. */
export function serializeBoundedJson(
  root: unknown,
  maxBytes = MAX_BODY_BYTES,
  maxValues = MAX_BODY_VALUES
): string {
  const state: JsonEmitState = {
    chunks: [],
    bytes: 0,
    values: 0,
    openDepth: 0,
    maxBytes,
    maxValues,
    stack: [{ kind: 'value', value: root, depth: 0 }]
  };
  const indent = (depth: number): string => '  '.repeat(depth);

  while (state.stack.length > 0) {
    const frame = state.stack[state.stack.length - 1];
    if (frame.kind === 'value') {
      state.stack.pop();
      emitJsonValue(frame, state);
      continue;
    }
    const reserve = closingReserve(state.openDepth);
    if (frame.kind === 'array') {
      const prefix = `${frame.emitted > 0 ? ',' : ''}\n${indent(frame.depth)}`;
      if (
        frame.index >= frame.items.length ||
        state.values >= maxValues ||
        state.bytes + utf8ByteLength(prefix) + 8 + reserve > maxBytes
      ) {
        state.stack.pop();
        state.openDepth--;
        pushChunk(state, frame.emitted > 0 ? `\n${indent(frame.depth - 1)}]` : ']');
        continue;
      }
      pushChunk(state, prefix);
      const item = frame.items[frame.index++];
      frame.emitted++;
      state.stack.push({ kind: 'value', value: item, depth: frame.depth });
      continue;
    }

    const closeObject = (): void => {
      state.stack.pop();
      state.openDepth--;
      pushChunk(state, frame.emitted > 0 ? `\n${indent(frame.depth - 1)}}` : '}');
    };
    if (frame.index >= frame.keys.length || state.values >= maxValues) {
      closeObject();
      continue;
    }
    const key = frame.keys[frame.index];
    const encodedKey = encodeJsonKey(key);
    const prefix = `${frame.emitted > 0 ? ',' : ''}\n${indent(frame.depth)}${encodedKey}: `;
    if (state.bytes + utf8ByteLength(prefix) + 8 + reserve > maxBytes) {
      closeObject();
      continue;
    }
    pushChunk(state, prefix);
    frame.index++;
    frame.emitted++;
    state.stack.push({
      kind: 'value',
      value: frame.record[key],
      depth: frame.depth,
      parentKey: key
    });
  }

  return state.chunks.join('');
}
