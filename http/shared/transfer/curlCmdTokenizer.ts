import type { TokenizeResult } from './curlTokenizer';

const isSpace = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
const isVarStart = (ch: string): boolean =>
  (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
const isVarChar = (ch: string): boolean => isVarStart(ch) || (ch >= '0' && ch <= '9');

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
    if (ch === '^') {
      // DevTools cmd format encodes an inner quote as `^\^"`.
      if (input.slice(i, i + 4) === '^\\^"') {
        out += '"';
        i += 4;
        continue;
      }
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

/** Splits a Windows cmd cURL command into tokens without executing or expanding variables. */
export function tokenizeCmd(input: string): TokenizeResult {
  const tokens: string[] = [];
  let shellExpansions = 0;
  let current = '';
  let hasToken = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i];
    if (isSpace(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      i++;
      continue;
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
  if (hasToken) tokens.push(current);
  return { ok: true, tokens, shellExpansions };
}
