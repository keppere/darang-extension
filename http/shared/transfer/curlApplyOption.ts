import type {
  HttpAuth,
  HttpField,
  HttpPart,
  HttpRequestSettings
} from '@ext/http/shared/collection.types';
import { parseCurlFormPart, type DataEntry } from './curlBody';
import {
  isExpandOption,
  LONG_CONNECTION_VALUE_OPTIONS,
  LONG_SKIP_VALUE_OPTIONS,
  SHORT_SKIP_VALUE_OPTIONS
} from './curlOptions';
import type { ImportNote } from './importResult';
import { readAwsScheme, type CurlAuthScheme } from './curlSignIn';

export interface ParsedCurlState {
  explicitMethod?: string;
  useGet: boolean;
  useHead: boolean;
  hasUploadFile: boolean;
  hasUnsupportedAuth: boolean;
  authScheme?: CurlAuthScheme;
  onlyFirstCommand: boolean;
  url?: string;
  urlQueries: string[];
  headers: HttpField[];
  data: DataEntry[];
  parts: HttpPart[];
  auth?: HttpAuth;
  settings: HttpRequestSettings;
  notes: ImportNote[];
  filePathsCleared: number;
  nextId: number;
}

export const makeCurlId = (state: ParsedCurlState, prefix: string): string =>
  `${prefix}_${state.nextId++}`;

function addHeader(state: ParsedCurlState, raw: string): void {
  // `-H @file` (including Windows paths like `@C:\...`) reads headers from a local file in cURL.
  if (raw.startsWith('@')) {
    if (raw.length > 1) state.filePathsCleared++;
    return;
  }
  const colon = raw.indexOf(':');
  if (colon !== -1) {
    const name = raw.slice(0, colon).trim();
    if (name === '') return;
    state.headers.push({
      id: makeCurlId(state, 'hdr'),
      name,
      value: raw.slice(colon + 1).trimStart()
    });
    return;
  }
  const semi = raw.indexOf(';');
  if (semi !== -1) {
    const name = raw.slice(0, semi).trim();
    if (name !== '') state.headers.push({ id: makeCurlId(state, 'hdr'), name, value: '' });
  }
}

function addCookie(state: ParsedCurlState, value: string): void {
  if (!value.includes('=')) {
    // `-b filename` reads a cookie file in cURL; never treat pasted paths as readable files.
    state.filePathsCleared++;
    return;
  }
  const existing = state.headers.find(h => h.name.toLowerCase() === 'cookie');
  if (existing) {
    existing.value = existing.value ? `${existing.value}; ${value}` : value;
  } else {
    state.headers.push({ id: makeCurlId(state, 'hdr'), name: 'Cookie', value });
  }
}

function applySpecialOption(state: ParsedCurlState, opt: string, value: string): void {
  switch (opt) {
    case '-r':
    case '--range': {
      const range = value.trim();
      if (range !== '') {
        state.headers.push({
          id: makeCurlId(state, 'hdr'),
          name: 'Range',
          value: /^bytes=/i.test(range) ? range : `bytes=${range}`
        });
      }
      return;
    }
    case '-T':
    case '--upload-file':
      state.hasUploadFile = true;
      state.filePathsCleared++;
      return;
    case '-K':
    case '--config':
      state.filePathsCleared++;
      return;
    case '--aws-sigv4':
      state.authScheme = readAwsScheme(value);
      if (state.authScheme) return;
      state.hasUnsupportedAuth = true;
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

export function applyCurlValueOption(state: ParsedCurlState, opt: string, value: string): void {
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
        nextId: () => makeCurlId(state, 'part')
      };
      const part = parseCurlFormPart(value, opt === '--form-string', counters);
      state.filePathsCleared = counters.filePathsCleared;
      if (part) state.parts.push(part);
      else state.notes.push({ kind: 'invalid-option-value', name: opt });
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
      state.headers.push({ id: makeCurlId(state, 'hdr'), name: 'User-Agent', value });
      return;
    case '-e':
    case '--referer':
      state.headers.push({ id: makeCurlId(state, 'hdr'), name: 'Referer', value });
      return;
    case '-m':
    case '--max-time': {
      const trimmed = value.trim();
      const seconds = trimmed === '' ? Number.NaN : Number(trimmed);
      if (Number.isFinite(seconds) && seconds >= 0) {
        state.settings.timeoutMs = Math.round(seconds * 1000);
      } else {
        state.notes.push({ kind: 'invalid-option-value', name: opt });
      }
      return;
    }
    case '--url':
      state.url = value;
      return;
    case '--url-query':
      state.urlQueries.push(value);
      return;
    default:
      applySpecialOption(state, opt, value);
  }
}
