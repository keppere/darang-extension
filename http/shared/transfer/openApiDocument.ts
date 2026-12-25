import {
  isAlias,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseAllDocuments,
  type Document,
  type Node
} from 'yaml';
import { utf8ByteLength } from '@shared/utils/utf8Size';
import {
  checkByteLimit,
  checkJsonDepth,
  MAX_IMPORT_DEPTH,
  UNSAFE_KEYS,
  type BoundedJsonResult
} from './bounds';
import { MAX_YAML_BYTES } from './openApiLimits';
import {
  checkOpenApiVersion,
  isPlainObject,
  isRawNumber,
  looksLikeOpenApi,
  neutralizeTemplateBraces,
  neutralizeUrlBraces,
  RawNumber,
  readOpenApiScalar,
  stripBom
} from './openApiSniff';
import { MAX_YAML_NODES, prescanYaml } from './openApiYamlScan';
import { isSpace } from './textHelpers';

export {
  checkOpenApiVersion,
  isPlainObject,
  isRawNumber,
  looksLikeOpenApi,
  neutralizeTemplateBraces,
  neutralizeUrlBraces,
  RawNumber,
  readOpenApiScalar
};

const MAX_YAML_ALIASES = 1_000;
const YAML_SIZE_ERROR = 'A YAML file can be up to 5 MB. Save it as JSON to import a larger one.';

const ALLOWED_YAML_TAGS: ReadonlySet<string> = new Set([
  'tag:yaml.org,2002:str',
  'tag:yaml.org,2002:int',
  'tag:yaml.org,2002:float',
  'tag:yaml.org,2002:bool',
  'tag:yaml.org,2002:null',
  'tag:yaml.org,2002:map',
  'tag:yaml.org,2002:seq'
]);

const JSON_NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

interface JsonReviverContext {
  source?: string;
}

function jsonReviver(key: string, value: unknown, context?: JsonReviverContext): unknown {
  if (key.length >= 9 && UNSAFE_KEYS.has(key)) return undefined;
  if (typeof value === 'number' && context?.source !== undefined) {
    if (!Number.isFinite(value)) return null;
    if (String(value) !== context.source && JSON_NUMBER_RE.test(context.source)) {
      return new RawNumber(context.source, value);
    }
  }
  return value;
}

function checkYamlByteLimit(text: string): string | undefined {
  if (text.length > MAX_YAML_BYTES) return YAML_SIZE_ERROR;
  if (text.length * 3 <= MAX_YAML_BYTES) return undefined;
  return utf8ByteLength(text) > MAX_YAML_BYTES ? YAML_SIZE_ERROR : undefined;
}

function checkYamlTag(node: Node): string | undefined {
  const tag = node.tag;
  if (tag !== undefined && !ALLOWED_YAML_TAGS.has(tag)) {
    return `Unsupported YAML tag "${tag}".`;
  }
  return undefined;
}

function convertYamlScalar(node: Node): unknown {
  if (!isScalar(node)) return null;
  const val = node.value;
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return null;
    if (
      typeof node.source === 'string' &&
      JSON_NUMBER_RE.test(node.source) &&
      String(val) !== node.source
    ) {
      return new RawNumber(node.source, val);
    }
    return val;
  }
  if (typeof val === 'string' || typeof val === 'boolean' || val === null) return val;
  return null;
}

function yamlKeyToString(keyNode: unknown): string | undefined {
  if (!isScalar(keyNode)) return undefined;
  const tagErr = checkYamlTag(keyNode);
  if (tagErr) return undefined;
  const converted = convertYamlScalar(keyNode);
  if (typeof converted === 'string') return converted;
  if (isRawNumber(converted)) return converted.raw;
  if (typeof converted === 'number' || typeof converted === 'boolean') return String(converted);
  return undefined;
}

type YamlFrame =
  | { kind: 'leave-alias'; target: Node }
  | { kind: 'visit'; node: unknown; depth: number; assign: (value: unknown) => void };

interface YamlWalkState {
  doc: Document<Node, boolean>;
  aliasCount: number;
  nodeCount: number;
  activeAliases: Set<Node>;
  stack: YamlFrame[];
}

function visitYamlNode(
  frame: Extract<YamlFrame, { kind: 'visit' }>,
  state: YamlWalkState
): string | undefined {
  state.nodeCount++;
  if (state.nodeCount > MAX_YAML_NODES) return 'The YAML document is too large to import.';

  const { node, depth, assign } = frame;
  if (node === null || node === undefined) {
    assign(null);
    return undefined;
  }
  if (isAlias(node)) {
    state.aliasCount++;
    if (state.aliasCount > MAX_YAML_ALIASES) return 'The YAML document expands too many aliases.';
    const target = node.resolve(state.doc);
    if (!target) return 'The YAML document contains an unresolved alias.';
    if (state.activeAliases.has(target)) return 'The YAML document contains a circular alias.';
    state.activeAliases.add(target);
    state.stack.push({ kind: 'leave-alias', target });
    state.stack.push({ kind: 'visit', node: target, depth, assign });
    return undefined;
  }
  if (isScalar(node)) {
    const tagErr = checkYamlTag(node);
    if (tagErr) return tagErr;
    assign(convertYamlScalar(node));
    return undefined;
  }
  if (isMap(node)) {
    const tagErr = checkYamlTag(node);
    if (tagErr) return tagErr;
    if (depth + 1 > MAX_IMPORT_DEPTH) return 'The OpenAPI document is nested too deeply.';
    const record: Record<string, unknown> = {};
    assign(record);
    for (let i = node.items.length - 1; i >= 0; i--) {
      const pair = node.items[i];
      if (!isPair(pair)) continue;
      if (isScalar(pair.key)) {
        const keyTagErr = checkYamlTag(pair.key);
        if (keyTagErr) return keyTagErr;
      }
      const key = yamlKeyToString(pair.key);
      if (key === undefined) return 'YAML mapping keys must be scalar values.';
      if (UNSAFE_KEYS.has(key)) continue;
      state.stack.push({
        kind: 'visit',
        node: pair.value,
        depth: depth + 1,
        assign: val => {
          record[key] = val;
        }
      });
    }
    return undefined;
  }
  if (isSeq(node)) {
    const tagErr = checkYamlTag(node);
    if (tagErr) return tagErr;
    if (depth + 1 > MAX_IMPORT_DEPTH) return 'The OpenAPI document is nested too deeply.';
    const arr: unknown[] = new Array<unknown>(node.items.length);
    assign(arr);
    for (let i = node.items.length - 1; i >= 0; i--) {
      const idx = i;
      state.stack.push({
        kind: 'visit',
        node: node.items[idx],
        depth: depth + 1,
        assign: val => {
          arr[idx] = val;
        }
      });
    }
    return undefined;
  }
  assign(null);
  return undefined;
}

function convertYamlDocument(doc: Document<Node, boolean>): BoundedJsonResult {
  let rootValue: unknown = undefined;
  const state: YamlWalkState = {
    doc,
    aliasCount: 0,
    nodeCount: 0,
    activeAliases: new Set(),
    stack: [
      {
        kind: 'visit',
        node: doc.contents,
        depth: 0,
        assign: val => {
          rootValue = val;
        }
      }
    ]
  };
  while (state.stack.length > 0) {
    const frame = state.stack.pop();
    if (!frame) break;
    if (frame.kind === 'leave-alias') {
      state.activeAliases.delete(frame.target);
      continue;
    }
    const err = visitYamlNode(frame, state);
    if (err) return { ok: false, message: err };
  }
  return { ok: true, value: rootValue };
}

function tryFastJson(source: string): BoundedJsonResult | undefined {
  let start = 0;
  while (start < source.length && isSpace(source[start])) start++;
  if (source[start] !== '{') return undefined;
  if (!checkJsonDepth(source, MAX_IMPORT_DEPTH)) {
    return { ok: false, message: 'The OpenAPI document is nested too deeply.' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source, jsonReviver) as unknown;
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed)) {
    return { ok: false, message: 'The OpenAPI document must be an object.' };
  }
  return { ok: true, value: parsed };
}

/** Parses bounded JSON or YAML OpenAPI text without throwing, logging, or losing raw numeric spelling. */
export function parseOpenApiDocument(text: unknown): BoundedJsonResult {
  if (typeof text !== 'string') return { ok: false, message: 'Input must be text.' };
  const sizeError = checkByteLimit(text);
  if (sizeError) return { ok: false, message: sizeError };
  const source = stripBom(text);
  if (source.trim() === '') return { ok: false, message: 'The OpenAPI input is empty.' };

  const fastJson = tryFastJson(source);
  if (fastJson) return fastJson;

  const yamlSizeError = checkYamlByteLimit(source);
  if (yamlSizeError) return { ok: false, message: yamlSizeError };
  const scanError = prescanYaml(source);
  if (scanError) return { ok: false, message: scanError };

  let docs: ReturnType<typeof parseAllDocuments>;
  try {
    docs = parseAllDocuments(source, {
      schema: 'core',
      merge: false,
      resolveKnownTags: false,
      uniqueKeys: false,
      logLevel: 'silent',
      strict: true
    });
  } catch {
    return { ok: false, message: 'The input is not valid JSON or YAML.' };
  }
  if ('empty' in docs || docs.length === 0) {
    return { ok: false, message: 'The OpenAPI input is empty.' };
  }
  if (docs.length > 1) {
    return {
      ok: false,
      message: 'Expected a single OpenAPI document, not a multi-document YAML stream.'
    };
  }
  const [doc] = docs;
  if (doc.errors.length > 0) {
    return { ok: false, message: 'The input is not valid JSON or YAML.' };
  }
  const converted = convertYamlDocument(doc);
  if (!converted.ok) return converted;
  if (!isPlainObject(converted.value)) {
    return { ok: false, message: 'The OpenAPI document must be an object.' };
  }
  return converted;
}

/** Parses a JSON string example that represents an object or array, preserving exact numbers. */
export function parseJsonExampleObjectOrArray(raw: string): unknown {
  let start = 0;
  while (start < raw.length && isSpace(raw[start])) start++;
  if (raw[start] !== '{' && raw[start] !== '[') return undefined;
  if (checkByteLimit(raw)) return undefined;
  if (!checkJsonDepth(raw, MAX_IMPORT_DEPTH)) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw, jsonReviver) as unknown;
  } catch {
    return undefined;
  }
  if (!isPlainObject(parsed) && !Array.isArray(parsed)) return undefined;
  return parsed;
}
