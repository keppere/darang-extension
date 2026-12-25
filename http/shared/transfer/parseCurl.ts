import type {
  HttpAuth,
  HttpField,
  HttpPart,
  HttpRequestSettings,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import {
  buildCurlBody,
  dataEntriesToFields,
  parseCurlFormPart,
  splitUrlQuery,
  type DataEntry
} from './curlBody';
import {
  isExpandOption,
  LONG_CONNECTION_FLAGS,
  LONG_CONNECTION_VALUE_OPTIONS,
  LONG_NOOP_FLAGS,
  LONG_SKIP_VALUE_OPTIONS,
  LONG_VALUE_OPTIONS,
  SHORT_NOOP_FLAGS,
  SHORT_SKIP_VALUE_OPTIONS,
  SHORT_VALUE_OPTIONS
} from './curlOptions';
import { tokenizeCurl } from './curlTokenizer';
import type { ImportNote, RequestImportResult } from './importResult';
import { moveRequestSecrets } from './moveSecrets';

interface ParsedState {
  explicitMethod?: string;
  useGet: boolean;
  useHead: boolean;
  url?: string;
  headers: HttpField[];
  data: DataEntry[];
  parts: HttpPart[];
  auth?: HttpAuth;
  settings: HttpRequestSettings;
  notes: ImportNote[];
  filePathsCleared: number;
  nextId: number;
}

const makeId = (state: ParsedState, prefix: string): string => `${prefix}_${state.nextId++}`;

function addHeader(state: ParsedState, raw: string): void {
  const colon = raw.indexOf(':');
  if (colon !== -1) {
    const name = raw.slice(0, colon).trim();
    if (name === '') return;
    state.headers.push({ id: makeId(state, 'hdr'), name, value: raw.slice(colon + 1).trimStart() });
    return;
  }
  const semi = raw.indexOf(';');
  if (semi !== -1) {
    const name = raw.slice(0, semi).trim();
    if (name !== '') state.headers.push({ id: makeId(state, 'hdr'), name, value: '' });
  }
}

function addCookie(state: ParsedState, value: string): void {
  if (!value.includes('=')) {
    // `-b filename` reads a cookie file in cURL; never treat pasted paths as readable files.
    state.filePathsCleared++;
    return;
  }
  const existing = state.headers.find(h => h.name.toLowerCase() === 'cookie');
  if (existing) {
    existing.value = existing.value ? `${existing.value}; ${value}` : value;
  } else {
    state.headers.push({ id: makeId(state, 'hdr'), name: 'Cookie', value });
  }
}

function applySpecialOption(state: ParsedState, opt: string, value: string): void {
  switch (opt) {
    case '-r':
    case '--range': {
      const range = value.trim();
      if (range !== '') {
        state.headers.push({
          id: makeId(state, 'hdr'),
          name: 'Range',
          value: /^bytes=/i.test(range) ? range : `bytes=${range}`
        });
      }
      return;
    }
    case '-T':
    case '--upload-file':
    case '-K':
    case '--config':
      state.filePathsCleared++;
      return;
    case '--aws-sigv4':
      state.notes.push({ kind: 'unsupported-auth', name: 'aws-sigv4' });
      return;
    default:
      if (LONG_CONNECTION_VALUE_OPTIONS.has(opt) || opt === '-x' || opt === '-U' || opt === '-E') {
        state.notes.push({ kind: 'connection-option', name: opt });
      } else if (
        SHORT_SKIP_VALUE_OPTIONS.has(opt) ||
        LONG_SKIP_VALUE_OPTIONS.has(opt) ||
        isExpandOption(opt)
      ) {
        state.notes.push({ kind: 'unknown-option', name: opt });
      }
  }
}

function applyValueOption(state: ParsedState, opt: string, value: string): void {
  switch (opt) {
    case '-X':
    case '--request':
      state.explicitMethod = value.trim();
      return;
    case '-H':
    case '--header':
      addHeader(state, value);
      return;
    case '-d':
    case '--data':
    case '--data-ascii':
      state.data.push({ kind: 'data', value });
      return;
    case '--data-raw':
      state.data.push({ kind: 'raw', value });
      return;
    case '--data-binary':
      state.data.push({ kind: 'binary', value });
      return;
    case '--data-urlencode':
      state.data.push({ kind: 'urlencode', value });
      return;
    case '--json':
      state.data.push({ kind: 'json', value });
      return;
    case '-F':
    case '--form':
    case '--form-string': {
      const counters = {
        filePathsCleared: state.filePathsCleared,
        nextId: () => makeId(state, 'part')
      };
      const part = parseCurlFormPart(value, opt === '--form-string', counters);
      state.filePathsCleared = counters.filePathsCleared;
      if (part) state.parts.push(part);
      return;
    }
    case '-u':
    case '--user': {
      const colon = value.indexOf(':');
      state.auth = {
        kind: 'basic',
        username: colon === -1 ? value : value.slice(0, colon),
        password: colon === -1 ? '' : value.slice(colon + 1)
      };
      return;
    }
    case '--oauth2-bearer':
      state.auth = { kind: 'bearer', token: value };
      return;
    case '-b':
    case '--cookie':
      addCookie(state, value);
      return;
    case '-A':
    case '--user-agent':
      state.headers.push({ id: makeId(state, 'hdr'), name: 'User-Agent', value });
      return;
    case '-e':
    case '--referer':
      state.headers.push({ id: makeId(state, 'hdr'), name: 'Referer', value });
      return;
    case '-m':
    case '--max-time': {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) {
        state.settings.timeoutMs = Math.round(seconds * 1000);
      }
      return;
    }
    case '--url':
      state.url = value;
      return;
    default:
      applySpecialOption(state, opt, value);
  }
}

function handleLongOption(
  state: ParsedState,
  token: string,
  tokens: readonly string[],
  index: number
): number {
  const eq = token.indexOf('=');
  const name = eq === -1 ? token : token.slice(0, eq);
  const inlineVal = eq === -1 ? undefined : token.slice(eq + 1);

  if (name === '--get') {
    state.useGet = true;
    return index + 1;
  }
  if (name === '--head') {
    state.useHead = true;
    return index + 1;
  }
  if (name === '--location') {
    state.settings.followRedirects = true;
    return index + 1;
  }
  if (LONG_NOOP_FLAGS.has(name)) return index + 1;
  if (LONG_CONNECTION_FLAGS.has(name)) {
    state.notes.push({ kind: 'connection-option', name });
    return index + 1;
  }
  if (
    LONG_VALUE_OPTIONS.has(name) ||
    LONG_CONNECTION_VALUE_OPTIONS.has(name) ||
    LONG_SKIP_VALUE_OPTIONS.has(name) ||
    isExpandOption(name)
  ) {
    if (inlineVal !== undefined) {
      applyValueOption(state, name, inlineVal);
      return index + 1;
    }
    if (index + 1 < tokens.length) {
      applyValueOption(state, name, tokens[index + 1]);
      return index + 2;
    }
    return index + 1;
  }
  // Never guess that the next token is an unknown option's value unless `=` attached it.
  state.notes.push({ kind: 'unknown-option', name });
  return index + 1;
}

function handleShortCluster(
  state: ParsedState,
  token: string,
  tokens: readonly string[],
  index: number
): number {
  for (let pos = 1; pos < token.length; pos++) {
    const flag = token[pos];
    if (SHORT_VALUE_OPTIONS.has(flag)) {
      const attached = token.slice(pos + 1);
      if (attached.length > 0) {
        applyValueOption(state, `-${flag}`, attached);
        return index + 1;
      }
      if (index + 1 < tokens.length) {
        applyValueOption(state, `-${flag}`, tokens[index + 1]);
        return index + 2;
      }
      return index + 1;
    }
    if (flag === 'G') state.useGet = true;
    else if (flag === 'I') state.useHead = true;
    else if (flag === 'L') state.settings.followRedirects = true;
    else if (flag === 'k') state.notes.push({ kind: 'connection-option', name: '-k' });
    else if (!SHORT_NOOP_FLAGS.has(flag)) {
      state.notes.push({ kind: 'unknown-option', name: `-${flag}` });
    }
  }
  return index + 1;
}

function consumeTokens(tokens: readonly string[], state: ParsedState): void {
  let positionalOnly = false;
  let i = 1;
  while (i < tokens.length) {
    const token = tokens[i];
    if (positionalOnly) {
      if (state.url === undefined) state.url = token;
      i++;
      continue;
    }
    if (token === '--') {
      positionalOnly = true;
      i++;
      continue;
    }
    if (token.startsWith('--')) {
      i = handleLongOption(state, token, tokens, i);
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      i = handleShortCluster(state, token, tokens, i);
      continue;
    }
    if (state.url === undefined) state.url = token;
    i++;
  }
}

/** Parses one POSIX or Windows cmd cURL command into a Darang request with secrets extracted. */
export function parseCurl(input: unknown): RequestImportResult {
  const tokenized = tokenizeCurl(input);
  if (!tokenized.ok) return tokenized;
  const { tokens, shellExpansions } = tokenized;
  if (tokens.length === 0) return { ok: false, message: 'The cURL command is empty.' };

  const command = tokens[0].toLowerCase();
  if (command !== 'curl' && command !== 'curl.exe') {
    return { ok: false, message: 'Input must start with a curl command.' };
  }

  const state: ParsedState = {
    useGet: false,
    useHead: false,
    headers: [],
    data: [],
    parts: [],
    settings: {},
    notes: [],
    filePathsCleared: 0,
    nextId: 1
  };
  consumeTokens(tokens, state);

  if (!state.url) return { ok: false, message: 'No URL was found in the cURL command.' };

  const { url, params } = splitUrlQuery(state.url, prefix => makeId(state, prefix));
  const bodyCounters = {
    filePathsCleared: state.filePathsCleared,
    nextId: () => makeId(state, 'field')
  };
  if (state.useGet && state.data.length > 0) {
    params.push(...dataEntriesToFields(state.data, bodyCounters));
  }
  const body = buildCurlBody(state.useGet, state.parts, state.data, state.headers, bodyCounters);
  state.filePathsCleared = bodyCounters.filePathsCleared;

  const method =
    state.explicitMethod || (state.useHead ? 'HEAD' : state.useGet ? 'GET' : body ? 'POST' : 'GET');
  const hasSettings =
    state.settings.timeoutMs !== undefined || state.settings.followRedirects !== undefined;

  const rawRequest: HttpRequestTemplate = {
    method,
    url,
    params,
    headers: state.headers,
    ...(body ? { body } : {}),
    ...(state.auth ? { auth: state.auth } : {}),
    ...(hasSettings ? { settings: state.settings } : {})
  };

  const { request, secrets } = moveRequestSecrets(rawRequest);
  const notes = [...state.notes];
  if (shellExpansions > 0) notes.push({ kind: 'shell-expansion', count: shellExpansions });
  if (state.filePathsCleared > 0) {
    notes.push({ kind: 'file-path-cleared', count: state.filePathsCleared });
  }
  if (secrets.length > 0) notes.push({ kind: 'secrets-moved', count: secrets.length });

  return { ok: true, request, secrets, notes };
}
