// ──────────────────────────────────────────────
// redisTokenizer.ts — redis-cli-compatible command tokenizer and console block parser.
//
// Splits a document into commands on newlines outside quotes (so quoted JSON or multi-line
// strings stay in one command), skips blank lines and `#` comment lines, and never splits on `;`.
// Process-neutral: uses only standard Uint8Array / TextEncoder / TextDecoder.
// ──────────────────────────────────────────────

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

const CH_LF = 10;
const CH_CR = 13;
const CH_TAB = 9;
const CH_VT = 11;
const CH_FF = 12;
const CH_SPACE = 32;
const CH_BACKSLASH = 92;
const CH_DQUOTE = 34;
const CH_SQUOTE = 39;
const CH_HASH = 35;

export interface RedisToken {
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly quote?: '"' | "'";
}

export interface ParsedRedisCommand {
  readonly args: readonly string[];
  readonly argBytes: readonly Uint8Array[];
  readonly tokens: readonly RedisToken[];
  readonly raw: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly unterminatedQuote?: '"' | "'";
}

export interface RedisConsoleBlock {
  readonly raw: string;
  readonly startLine: number;
  readonly endLine: number;
}

function isHorizontalWhitespace(code: number): boolean {
  return code === CH_SPACE || code === CH_TAB || code === CH_VT || code === CH_FF || code === CH_CR;
}

function isHexDigit(code: number): boolean {
  return (
    (code >= 48 && code <= 57) || // 0-9
    (code >= 65 && code <= 70) || // A-F
    (code >= 97 && code <= 102) // a-f
  );
}

function pushUtf8(out: number[], text: string): void {
  const encoded = utf8Encoder.encode(text);
  for (let i = 0; i < encoded.length; i++) {
    out.push(encoded[i]);
  }
}

/**
 * Tokenizes a Redis console document into commands.
 * - Newlines outside quotes terminate a command.
 * - Blank lines and `#` comment lines (starting with `#` before any token) are skipped.
 * - Double quotes (`"..."`) support newline/tab/quote/backslash/hex escapes and may span lines.
 * - Single quotes (`'...'`) are literal except escaped single quote and may span lines.
 * - Semicolons (`;`) are ordinary characters and never split commands.
 */
export function tokenizeRedisDocument(document: string): ParsedRedisCommand[] {
  const commands: ParsedRedisCommand[] = [];
  const len = document.length;
  let i = 0;
  let line = 1;

  let tokens: RedisToken[] = [];
  let cmdStartLine = 0;
  let cmdEndLine = 0;
  let cmdStartOffset = 0;
  let cmdEndOffset = 0;
  let unterminatedQuote: '"' | "'" | undefined;

  const flushCommand = (): void => {
    if (tokens.length === 0) return;
    commands.push({
      args: tokens.map(t => t.text),
      argBytes: tokens.map(t => t.bytes),
      tokens,
      raw: document.slice(cmdStartOffset, cmdEndOffset),
      startLine: cmdStartLine,
      endLine: cmdEndLine,
      startOffset: cmdStartOffset,
      endOffset: cmdEndOffset,
      ...(unterminatedQuote ? { unterminatedQuote } : {})
    });
    tokens = [];
    cmdStartLine = 0;
    cmdEndLine = 0;
    cmdStartOffset = 0;
    cmdEndOffset = 0;
    unterminatedQuote = undefined;
  };

  while (i < len) {
    const code = document.charCodeAt(i);

    if (code === CH_LF) {
      flushCommand();
      i++;
      line++;
      continue;
    }

    if (isHorizontalWhitespace(code)) {
      i++;
      continue;
    }

    // `#` at the beginning of a line (no tokens collected yet) starts a line comment.
    if (code === CH_HASH && tokens.length === 0) {
      while (i < len && document.charCodeAt(i) !== CH_LF) i++;
      continue;
    }

    const tokenStartOffset = i;
    const tokenStartLine = line;

    if (code === CH_DQUOTE) {
      i++; // consume opening '"'
      const byteArr: number[] = [];
      let closed = false;
      while (i < len) {
        const c = document.charCodeAt(i);
        if (c === CH_DQUOTE) {
          i++;
          closed = true;
          break;
        }
        if (c === CH_BACKSLASH && i + 1 < len) {
          const next = document[i + 1];
          const nextCode = document.charCodeAt(i + 1);
          if (
            next === 'x' &&
            i + 3 < len &&
            isHexDigit(document.charCodeAt(i + 2)) &&
            isHexDigit(document.charCodeAt(i + 3))
          ) {
            byteArr.push(parseInt(document.slice(i + 2, i + 4), 16));
            i += 4;
            continue;
          }
          i += 2;
          if (next === 'n') {
            byteArr.push(0x0a);
          } else if (next === 'r') {
            byteArr.push(0x0d);
          } else if (next === 't') {
            byteArr.push(0x09);
          } else if (next === 'b') {
            byteArr.push(0x08);
          } else if (next === 'a') {
            byteArr.push(0x07);
          } else if (nextCode === CH_DQUOTE) {
            byteArr.push(0x22);
          } else if (nextCode === CH_BACKSLASH) {
            byteArr.push(0x5c);
          } else if (nextCode === CH_LF) {
            byteArr.push(0x0a);
            line++;
          } else {
            pushUtf8(byteArr, next);
          }
          continue;
        }
        if (c === CH_LF) {
          byteArr.push(0x0a);
          i++;
          line++;
          continue;
        }
        const cp = document.codePointAt(i);
        const charLen = cp !== undefined && cp > 0xffff ? 2 : 1;
        pushUtf8(byteArr, document.slice(i, i + charLen));
        i += charLen;
      }

      if (!closed) {
        unterminatedQuote = '"';
      }

      const bytes = new Uint8Array(byteArr);
      const token: RedisToken = {
        text: utf8Decoder.decode(bytes),
        bytes,
        startOffset: tokenStartOffset,
        endOffset: i,
        quote: '"'
      };
      if (tokens.length === 0) {
        cmdStartLine = tokenStartLine;
        cmdStartOffset = tokenStartOffset;
      }
      cmdEndLine = line;
      cmdEndOffset = i;
      tokens.push(token);
      continue;
    }

    if (code === CH_SQUOTE) {
      i++; // consume opening "'"
      let text = '';
      let closed = false;
      while (i < len) {
        const c = document.charCodeAt(i);
        if (c === CH_SQUOTE) {
          i++;
          closed = true;
          break;
        }
        if (c === CH_BACKSLASH && i + 1 < len && document.charCodeAt(i + 1) === CH_SQUOTE) {
          text += "'";
          i += 2;
          continue;
        }
        if (c === CH_LF) {
          text += String.fromCharCode(CH_LF);
          i++;
          line++;
          continue;
        }
        text += document[i];
        i++;
      }

      if (!closed) {
        unterminatedQuote = "'";
      }

      const bytes = utf8Encoder.encode(text);
      const token: RedisToken = {
        text,
        bytes,
        startOffset: tokenStartOffset,
        endOffset: i,
        quote: "'"
      };
      if (tokens.length === 0) {
        cmdStartLine = tokenStartLine;
        cmdStartOffset = tokenStartOffset;
      }
      cmdEndLine = line;
      cmdEndOffset = i;
      tokens.push(token);
      continue;
    }

    // Unquoted argument: runs until horizontal whitespace or newline.
    while (i < len) {
      const c = document.charCodeAt(i);
      if (c === CH_LF || isHorizontalWhitespace(c)) break;
      i++;
    }
    const text = document.slice(tokenStartOffset, i);
    const bytes = utf8Encoder.encode(text);
    const token: RedisToken = {
      text,
      bytes,
      startOffset: tokenStartOffset,
      endOffset: i
    };
    if (tokens.length === 0) {
      cmdStartLine = tokenStartLine;
      cmdStartOffset = tokenStartOffset;
    }
    cmdEndLine = line;
    cmdEndOffset = i;
    tokens.push(token);
  }

  flushCommand();
  return commands;
}

/**
 * Parses a Redis console document into runnable blocks.
 * Each logical command is one block, except `MULTI … EXEC` and `MULTI … DISCARD`
 * (when a matching terminator exists in the document) which are grouped into a single block.
 */
export function parseRedisConsoleBlocks(fullText: string): RedisConsoleBlock[] {
  const commands = tokenizeRedisDocument(fullText);
  const blocks: RedisConsoleBlock[] = [];

  for (let idx = 0; idx < commands.length; idx++) {
    const cmd = commands[idx];
    const head = cmd.args[0]?.toUpperCase();

    if (head === 'MULTI') {
      let endIdx = -1;
      for (let j = idx + 1; j < commands.length; j++) {
        const nextHead = commands[j].args[0]?.toUpperCase();
        if (nextHead === 'EXEC' || nextHead === 'DISCARD') {
          endIdx = j;
          break;
        }
        if (nextHead === 'MULTI') break;
      }
      if (endIdx !== -1) {
        const last = commands[endIdx];
        blocks.push({
          raw: fullText.slice(cmd.startOffset, last.endOffset),
          startLine: cmd.startLine,
          endLine: last.endLine
        });
        idx = endIdx;
        continue;
      }
    }

    blocks.push({
      raw: cmd.raw,
      startLine: cmd.startLine,
      endLine: cmd.endLine
    });
  }

  return blocks;
}

/**
 * Finds the Redis console block covering `lineNumber` (1-based) for Run Current Command.
 * When the cursor sits on a blank or comment line, picks the nearest preceding block
 * (or the first block when above all commands).
 */
export function getRedisBlockAtLine(
  fullText: string,
  lineNumber: number
): { text: string; startLine?: number; endLine?: number } {
  const blocks = parseRedisConsoleBlocks(fullText);
  if (blocks.length === 0) {
    return { text: '' };
  }

  for (const block of blocks) {
    if (lineNumber >= block.startLine && lineNumber <= block.endLine) {
      return { text: block.raw, startLine: block.startLine, endLine: block.endLine };
    }
  }

  let preceding: RedisConsoleBlock | undefined;
  for (const block of blocks) {
    if (block.endLine < lineNumber) {
      preceding = block;
    } else {
      break;
    }
  }
  const chosen = preceding ?? blocks[0];
  return { text: chosen.raw, startLine: chosen.startLine, endLine: chosen.endLine };
}
