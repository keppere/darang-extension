import { MAX_IMPORT_ITEMS } from './bounds';
import type { TokenizeResult } from './curlTokenizer';
import { isSpace, isVarChar, isVarStart } from './textHelpers';

function scanCmdEnvVar(input: string, start: number): { text: string; next: number } | undefined {
  if (input[start] !== '%' || !isVarStart(input[start + 1] ?? '')) return undefined;
  let i = start + 2;
  while (i < input.length && isVarChar(input[i])) i++;
  if (input[i] === '%') return { text: input.slice(start, i + 1), next: i + 1 };
  return undefined;
}

function skipCaretContinuation(input: string, pos: number): number | undefined {
  let j = pos + 1;
  while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j++;
  if (input[j] === '\r' && input[j + 1] === '\n') return j + 2;
  if (input[j] === '\n') return j + 1;
  return undefined;
}

function readCmdCaretQuote(
  input: string,
  start: number
): { ok: true; text: string; next: number; expansions: number } | { ok: false; message: string } {
  let out = '';
  let expansions = 0;
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '\\' || (ch === '^' && input[i + 1] === '\\')) {
      let slashes = 0;
      let j = i;
      while (j < input.length) {
        if (input[j] === '\\') {
          slashes++;
          j++;
        } else if (input[j] === '^' && input[j + 1] === '\\') {
          slashes++;
          j += 2;
        } else {
          break;
        }
      }
      if (input[j] === '^' && input[j + 1] === '"') {
        out += '\\'.repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) {
          out += '"';
          i = j + 2;
          continue;
        }
        return { ok: true, text: out, next: j + 2, expansions };
      }
      out += '\\'.repeat(slashes);
      i = j;
      continue;
    }
    if (ch === '^') {
      if (input[i + 1] === '"') return { ok: true, text: out, next: i + 2, expansions };
      const after = skipCaretContinuation(input, i);
      if (after !== undefined) {
        i = after;
        continue;
      }
      if (i + 1 < input.length) {
        out += input[i + 1];
        i += 2;
        continue;
      }
      out += '^';
      i++;
      continue;
    }
    if (ch === '%') {
      const env = scanCmdEnvVar(input, i);
      if (env) {
        out += env.text;
        i = env.next;
        expansions++;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return { ok: false, message: 'Unclosed quote in cURL command.' };
}

function readCmdDoubleQuote(
  input: string,
  start: number
): { ok: true; text: string; next: number; expansions: number } | { ok: false; message: string } {
  let out = '';
  let expansions = 0;
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '\\') {
      let slashes = 0;
      while (input[i + slashes] === '\\') slashes++;
      if (input[i + slashes] === '"') {
        out += '\\'.repeat(Math.floor(slashes / 2));
        if (slashes % 2 === 1) {
          out += '"';
          i += slashes + 1;
          continue;
        }
        return { ok: true, text: out, next: i + slashes + 1, expansions };
      }
      out += '\\'.repeat(slashes);
      i += slashes;
      continue;
    }
    if (ch === '"') return { ok: true, text: out, next: i + 1, expansions };
    if (ch === '%') {
      const env = scanCmdEnvVar(input, i);
      if (env) {
        out += env.text;
        i = env.next;
        expansions++;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return { ok: false, message: 'Unclosed double quote in cURL command.' };
}

const isCommandSeparator = (ch: string): boolean => ch === '&' || ch === '|' || ch === ';';

/** Splits a Windows cmd cURL command into tokens without executing or expanding variables. */
export function tokenizeCmd(input: string): TokenizeResult {
  const tokens: string[] = [];
  let shellExpansions = 0;
  let current = '';
  let hasToken = false;
  let i = 0;

  const pushCurrent = (): string | undefined => {
    if (!hasToken) return undefined;
    if (tokens.length >= MAX_IMPORT_ITEMS) {
      return 'The cURL command exceeds the 20,000 token limit.';
    }
    tokens.push(current);
    current = '';
    hasToken = false;
    return undefined;
  };

  while (i < input.length) {
    const ch = input[i];
    if (isSpace(ch)) {
      const err = pushCurrent();
      if (err) return { ok: false, message: err };
      i++;
      continue;
    }
    if (isCommandSeparator(ch)) {
      const err = pushCurrent();
      if (err) return { ok: false, message: err };
      return { ok: true, tokens, shellExpansions, hasExtraCommands: true };
    }
    if (ch === '^') {
      const after = skipCaretContinuation(input, i);
      if (after !== undefined) {
        i = after;
        continue;
      }
      if (input[i + 1] === '"') {
        hasToken = true;
        const cq = readCmdCaretQuote(input, i + 2);
        if (!cq.ok) return cq;
        current += cq.text;
        shellExpansions += cq.expansions;
        i = cq.next;
        continue;
      }
      hasToken = true;
      if (i + 1 < input.length) {
        current += input[i + 1];
        i += 2;
      } else {
        current += '^';
        i++;
      }
      continue;
    }
    if (ch === '"') {
      hasToken = true;
      const dq = readCmdDoubleQuote(input, i + 1);
      if (!dq.ok) return dq;
      current += dq.text;
      shellExpansions += dq.expansions;
      i = dq.next;
      continue;
    }
    if (ch === '%') {
      const env = scanCmdEnvVar(input, i);
      if (env) {
        hasToken = true;
        current += env.text;
        i = env.next;
        shellExpansions++;
        continue;
      }
    }
    hasToken = true;
    current += ch;
    i++;
  }
  const err = pushCurrent();
  if (err) return { ok: false, message: err };
  return { ok: true, tokens, shellExpansions, hasExtraCommands: false };
}
