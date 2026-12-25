import { checkByteLimit, MAX_IMPORT_DEPTH, MAX_IMPORT_ITEMS } from './bounds';
import { tokenizeCmd } from './curlCmdTokenizer';
import { isSpace, isVarChar, isVarStart } from './textHelpers';

export type TokenizeResult =
  | { ok: true; tokens: string[]; shellExpansions: number; hasExtraCommands: boolean }
  | { ok: false; message: string };

type ScanResult = { ok: true; text: string; next: number } | { ok: false; message: string };

const isSpecialVar = (ch: string): boolean => '*@#?$-!0123456789'.includes(ch);
const isCommandSeparator = (ch: string): boolean => ch === '&' || ch === '|' || ch === ';';
const CMD_CARET_ESCAPED = new Set(['&', '|', '<', '>', '%', '"', '!']);

function isWindowsCmd(input: string): boolean {
  if (/^\s*curl\.exe(?:\s|$)/i.test(input)) return true;
  if (/^\s*curl\s+\^"/i.test(input)) return true;
  let inSingle = false;
  let inDouble = false;
  let hasUnquotedCaretEscape = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '\\' && i + 1 < input.length) {
        i++;
        continue;
      }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (ch === '\\' && i + 1 < input.length) {
      i++;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      continue;
    }
    if (ch === '^') {
      let j = i + 1;
      while (j < input.length && (input[j] === ' ' || input[j] === '\t')) j++;
      if (input[j] === '\r' || input[j] === '\n') return true;
      if (CMD_CARET_ESCAPED.has(input[i + 1] ?? '')) hasUnquotedCaretEscape = true;
    }
  }
  return hasUnquotedCaretEscape && !input.includes("'") && !/\\\r?\n/.test(input);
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

function readAnsiCQuote(input: string, start: number): ScanResult {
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

function scanCommandSub(input: string, start: number): ScanResult {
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
      if (depth > MAX_IMPORT_DEPTH) {
        return { ok: false, message: 'The cURL command is nested too deeply.' };
      }
    } else if (ch === ')') {
      depth--;
    }
    i++;
  }
  return { ok: true, text: input.slice(start, i), next: i };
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

function scanDollarExpansion(input: string, start: number): ScanResult | undefined {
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
      if (input[i] === '{') {
        depth++;
        if (depth > MAX_IMPORT_DEPTH) {
          return { ok: false, message: 'The cURL command is nested too deeply.' };
        }
      } else if (input[i] === '}') {
        depth--;
      }
      i++;
    }
    return { ok: true, text: input.slice(start, i), next: i };
  }
  if (isVarStart(next)) {
    let i = start + 2;
    while (i < input.length && isVarChar(input[i])) i++;
    return { ok: true, text: input.slice(start, i), next: i };
  }
  if (isSpecialVar(next)) return { ok: true, text: input.slice(start, start + 2), next: start + 2 };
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
        if (!sub.ok) return sub;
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
        if (!sub.ok) return sub;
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
  const err = pushCurrent();
  if (err) return { ok: false, message: err };
  return { ok: true, tokens, shellExpansions, hasExtraCommands: false };
}

/** Splits a POSIX or Windows cmd cURL command into arguments without executing or expanding anything. */
export function tokenizeCurl(input: unknown): TokenizeResult {
  if (typeof input !== 'string') return { ok: false, message: 'Input must be text.' };
  const sizeError = checkByteLimit(input);
  if (sizeError) return { ok: false, message: sizeError };
  return isWindowsCmd(input) ? tokenizeCmd(input) : tokenizePosix(input);
}
