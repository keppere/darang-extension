import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { applyCurlValueOption, makeCurlId, type ParsedCurlState } from './curlApplyOption';
import { buildCurlBody, dataEntriesToFields, parseUrlQueryEntry, splitUrlQuery } from './curlBody';
import {
  isExpandOption,
  LONG_CONNECTION_FLAGS,
  LONG_CONNECTION_VALUE_OPTIONS,
  LONG_NOOP_FLAGS,
  LONG_SKIP_VALUE_OPTIONS,
  LONG_UNSUPPORTED_AUTH_FLAGS,
  LONG_VALUE_OPTIONS,
  SHORT_NOOP_FLAGS,
  SHORT_VALUE_OPTIONS
} from './curlOptions';
import { tokenizeCurl } from './curlTokenizer';
import type { RequestImportResult } from './importResult';
import { moveRequestSecrets } from './moveSecrets';
import { curlSignIn } from './curlSignIn';

function handleLongOption(
  state: ParsedCurlState,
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
  if (name === '--location' || name === '--follow') {
    state.settings.followRedirects = true;
    return index + 1;
  }
  if (name === '--digest' || name === '--ntlm') {
    state.authScheme = { kind: name === '--ntlm' ? 'ntlm' : 'digest' };
    return index + 1;
  }
  if (Object.hasOwn(LONG_UNSUPPORTED_AUTH_FLAGS, name)) {
    state.hasUnsupportedAuth = true;
    state.notes.push({ kind: 'unsupported-auth', name: LONG_UNSUPPORTED_AUTH_FLAGS[name] });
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
      applyCurlValueOption(state, name, inlineVal);
      return index + 1;
    }
    if (index + 1 < tokens.length) {
      applyCurlValueOption(state, name, tokens[index + 1]);
      return index + 2;
    }
    return index + 1;
  }
  // Never guess that the next token is an unknown option's value unless `=` attached it.
  state.notes.push({ kind: 'unknown-option', name });
  return index + 1;
}

function handleShortCluster(
  state: ParsedCurlState,
  token: string,
  tokens: readonly string[],
  index: number
): number {
  for (let pos = 1; pos < token.length; pos++) {
    const flag = token[pos];
    if (flag === ':') {
      state.onlyFirstCommand = true;
      return tokens.length;
    }
    if (SHORT_VALUE_OPTIONS.has(flag)) {
      const attached = token.slice(pos + 1);
      if (attached.length > 0) {
        applyCurlValueOption(state, `-${flag}`, attached);
        return index + 1;
      }
      if (index + 1 < tokens.length) {
        applyCurlValueOption(state, `-${flag}`, tokens[index + 1]);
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

function consumeTokens(tokens: readonly string[], state: ParsedCurlState): void {
  let positionalOnly = false;
  let i = 1;
  while (i < tokens.length) {
    const token = tokens[i];
    if (positionalOnly) {
      if (state.url === undefined) state.url = token;
      i++;
      continue;
    }
    if (token === '--next' || token === '-:') {
      state.onlyFirstCommand = true;
      break;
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
  const { tokens, shellExpansions, hasExtraCommands } = tokenized;
  if (tokens.length === 0) return { ok: false, message: 'The cURL command is empty.' };

  const command = tokens[0].toLowerCase();
  if (command !== 'curl' && command !== 'curl.exe') {
    return { ok: false, message: 'Input must start with a curl command.' };
  }

  const state: ParsedCurlState = {
    useGet: false,
    useHead: false,
    hasUploadFile: false,
    hasUnsupportedAuth: false,
    onlyFirstCommand: hasExtraCommands,
    urlQueries: [],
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

  const { url, params } = splitUrlQuery(state.url, prefix => makeCurlId(state, prefix));
  const bodyCounters = {
    filePathsCleared: state.filePathsCleared,
    nextId: () => makeCurlId(state, 'field')
  };
  const queryCounters = {
    filePathsCleared: bodyCounters.filePathsCleared,
    nextId: () => makeCurlId(state, 'param')
  };
  for (const rawQuery of state.urlQueries) {
    const field = parseUrlQueryEntry(rawQuery, queryCounters);
    if (field) params.push(field);
  }
  bodyCounters.filePathsCleared = queryCounters.filePathsCleared;
  if (state.useGet && state.data.length > 0) {
    params.push(...dataEntriesToFields(state.data, bodyCounters));
  }
  const { body, dataDropped } = buildCurlBody(
    state.useGet,
    state.parts,
    state.data,
    state.headers,
    bodyCounters
  );
  state.filePathsCleared = bodyCounters.filePathsCleared;

  const method =
    state.explicitMethod ||
    (state.useHead
      ? 'HEAD'
      : state.useGet
        ? 'GET'
        : state.hasUploadFile
          ? 'PUT'
          : body
            ? 'POST'
            : 'GET');
  const { auth, headers } = curlSignIn(
    state.hasUnsupportedAuth && state.auth?.kind === 'basic' ? undefined : state.auth,
    state.authScheme,
    state.headers
  );
  const hasSettings =
    state.settings.timeoutMs !== undefined || state.settings.followRedirects !== undefined;

  const rawRequest: HttpRequestTemplate = {
    method,
    url,
    params,
    headers,
    ...(body ? { body } : {}),
    ...(auth ? { auth } : {}),
    ...(hasSettings ? { settings: state.settings } : {})
  };

  const { request, secrets, credentialsInBody } = moveRequestSecrets(rawRequest);
  const notes = [...state.notes];
  if (state.onlyFirstCommand) notes.push({ kind: 'only-first-command' });
  if (shellExpansions > 0) notes.push({ kind: 'shell-expansion', count: shellExpansions });
  if (state.filePathsCleared > 0) {
    notes.push({ kind: 'file-path-cleared', count: state.filePathsCleared });
  }
  if (dataDropped > 0) notes.push({ kind: 'data-dropped', count: dataDropped });
  if (credentialsInBody > 0) notes.push({ kind: 'credentials-in-body', count: credentialsInBody });
  if (secrets.length > 0) notes.push({ kind: 'secrets-moved', count: secrets.length });

  return { ok: true, request, secrets, notes };
}
