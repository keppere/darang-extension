import { checkByteLimit, MAX_IMPORT_DEPTH } from './bounds';
import { tokenizeCmd } from './curlCmdTokenizer';

export type TokenizeResult =
  { ok: true; tokens: string[]; shellExpansions: number } | { ok: false; message: string };

const isSpace = (ch: string): boolean => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
const isVarStart = (ch: string): boolean =>
  (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || ch === '_';
const isVarChar = (ch: string): boolean => isVarStart(ch) || (ch >= '0' && ch <= '9');
const isSpecialVar = (ch: string): boolean => '*@#?$-!0123456789'.includes(ch);

function isWindowsCmd(input: string): boolean {
  if (/^\s*curl\.exe(?:\s|$)/i.test(input)) return true;
  if (/^\s*curl\s+\^"/i.test(input)) return true;
  // Caret before newline outside single quotes indicates cmd line continuation.
  let inSingle = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (ch === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (inSingle) continue;
    if (ch === '^') {
      let j = i + 1;
      while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j++;
      if (input[j] === '\r' || input[j] === '\n') return true;
    }
  }
  return !input.includes("'") && !/\\\r?\n/.test(input) && /\^[&|<>%"!]/.test(input);
}

function readAnsiCEscape(input: string, start: number): { text: string; next: number } {
  const ch = input[start];
  if (ch === undefined) return { text: '\\', next: start };
  const simple: Record<string, string> = {
    a: '\x07',
    b: '\b',
    e: '\x1b',
    E: '\x1b',
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
    '\\': '\\',
    "'": "'",
    '"': '"'
  };
  if (Object.hasOwn(simple, ch)) return { text: simple[ch], next: start + 1 };
  if (ch === 'x' || ch === 'u' || ch === 'U') {
    const maxHex = ch === 'x' ? 2 : ch === 'u' ? 4 : 8;
    let end = start + 1;
    while (end < input.length && end - (start + 1) < maxHex && /^[0-9a-fA-F]$/.test(input[end])) {
      end++;
    }
    if (end > start + 1) {
      const code = Number.parseInt(input.slice(start + 1, end), 16);
      if (code <= 0x10ffff) return { text: String.fromCodePoint(code), next: end };
    }
  }
  if (ch >= '0' && ch <= '7') {
    let end = start + 1;
    while (end < input.length && end - start < 3 && input[end] >= '0' && input[end] <= '7') {
      end++;
    }
    const code = Number.parseInt(input.slice(start, end), 8) & 0xff;
    return { text: String.fromCharCode(code), next: end };
  }
  return { text: `\\${ch}`, next: start + 1 };
}

function readAnsiCQuote(
  input: string,
  start: number
): { ok: true; text: string; next: number } | { ok: false; message: string } {
  let out = '';
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "'") return { ok: true, text: out, next: i + 1 };
    if (ch === '\\') {
      const esc = readAnsiCEscape(input, i + 1);
      out += esc.text;
      i = esc.next;
    } else {
      out += ch;
      i++;
    }
  }
  return { ok: false, message: 'Unclosed ANSI-C quote in cURL command.' };
}

function scanCommandSub(input: string, start: number): { text: string; next: number } {
  let depth = 1;
  let i = start + 2;
  let inSingle = false;
  let inDouble = false;
  while (i < input.length && depth > 0) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '(') {
      depth++;
      if (depth > MAX_IMPORT_DEPTH) break;
    } else if (ch === ')') {
      depth--;
    }
    i++;
  }
  return { text: input.slice(start, i), next: i };
}

function scanBacktick(input: string, start: number): { text: string; next: number } {
  let i = start + 1;
  while (i < input.length) {
    if (input[i] === '\\' && i + 1 < input.length) {
      i += 2;
      continue;
    }
    if (input[i] === '`') {
      i++;
      break;
    }
    i++;
  }
  return { text: input.slice(start, i), next: i };
}

function scanDollarExpansion(
  input: string,
  start: number
): { text: string; next: number } | undefined {
  const next = input[start + 1];
  if (next === undefined) return undefined;
  if (next === '(') return scanCommandSub(input, start);
  if (next === '{') {
    let i = start + 2;
    let depth = 1;
    while (i < input.length && depth > 0) {
      if (input[i] === '\\' && i + 1 < input.length) {
        i += 2;
        continue;
      }
      if (input[i] === '{') depth++;
      else if (input[i] === '}') depth--;
      i++;
    }
    return { text: input.slice(start, i), next: i };
  }
  if (isVarStart(next)) {
    let i = start + 2;
    while (i < input.length && isVarChar(input[i])) i++;
    return { text: input.slice(start, i), next: i };
  }
  if (isSpecialVar(next)) return { text: input.slice(start, start + 2), next: start + 2 };
  return undefined;
}

function readDoubleQuote(
  input: string,
  start: number
): { ok: true; text: string; next: number; expansions: number } | { ok: false; message: string } {
  let out = '';
  let expansions = 0;
  let i = start;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '"') return { ok: true, text: out, next: i + 1, expansions };
    if (ch === '\\') {
      const next = input[i + 1];
      if (next === '\n') {
        i += 2;
        continue;
      }
      if (next === '\r' && input[i + 2] === '\n') {
        i += 3;
        continue;
      }
      if (next === '"' || next === '\\' || next === '$' || next === '`') {
        out += next;
        i += 2;
        continue;
      }
      out += '\\';
      i++;
      continue;
    }
    if (ch === '$') {
      const sub = scanDollarExpansion(input, i);
      if (sub) {
        out += sub.text;
        i = sub.next;
        expansions++;
        continue;
      }
    }
    if (ch === '`') {
      const sub = scanBacktick(input, i);
      out += sub.text;
      i = sub.next;
      expansions++;
      continue;
    }
    out += ch;
    i++;
  }
  return { ok: false, message: 'Unclosed double quote in cURL command.' };
}

function tokenizePosix(input: string): TokenizeResult {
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
    if (ch === '\\') {
      const next = input[i + 1];
      if (next === '\n') {
        i += 2;
        continue;
      }
      if (next === '\r' && input[i + 2] === '\n') {
        i += 3;
        continue;
      }
      hasToken = true;
      current += next ?? '\\';
      i += next !== undefined ? 2 : 1;
      continue;
    }
    if (ch === "'") {
      hasToken = true;
      const close = input.indexOf("'", i + 1);
      if (close === -1) return { ok: false, message: 'Unclosed single quote in cURL command.' };
      current += input.slice(i + 1, close);
      i = close + 1;
      continue;
    }
    if (ch === '$' && input[i + 1] === "'") {
      hasToken = true;
      const ansi = readAnsiCQuote(input, i + 2);
      if (!ansi.ok) return ansi;
      current += ansi.text;
      i = ansi.next;
      continue;
    }
    if (ch === '"') {
      hasToken = true;
      const dq = readDoubleQuote(input, i + 1);
      if (!dq.ok) return dq;
      current += dq.text;
      shellExpansions += dq.expansions;
      i = dq.next;
      continue;
    }
    if (ch === '$') {
      const sub = scanDollarExpansion(input, i);
      if (sub) {
        hasToken = true;
        current += sub.text;
        i = sub.next;
        shellExpansions++;
        continue;
      }
    }
    if (ch === '`') {
      hasToken = true;
      const sub = scanBacktick(input, i);
      current += sub.text;
      i = sub.next;
      shellExpansions++;
      continue;
    }
    hasToken = true;
    current += ch;
    i++;
  }
  if (hasToken) tokens.push(current);
  return { ok: true, tokens, shellExpansions };
}

/** Splits a POSIX or Windows cmd cURL command into arguments without executing or expanding anything. */
export function tokenizeCurl(input: unknown): TokenizeResult {
  if (typeof input !== 'string') return { ok: false, message: 'Input must be text.' };
  const sizeError = checkByteLimit(input);
  if (sizeError) return { ok: false, message: sizeError };
  return isWindowsCmd(input) ? tokenizeCmd(input) : tokenizePosix(input);
}
