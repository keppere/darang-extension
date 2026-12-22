// ──────────────────────────────────────────────
// dslConsole.ts — Kibana DevTools-style multi-request block parsing & formatting
// ──────────────────────────────────────────────

export interface DslBlock {
  raw: string;
  startLine: number;
  endLine: number;
}

/**
 * Strict regex matching a DSL console request line (e.g. `GET /_search`,
 * `POST /idx/_delete_by_query?conflicts=proceed`). End-anchored to prevent trailing tokens.
 *
 * NOTE: This regex and parsing logic MUST stay in sync across:
 * 1. extensions/dialect-elasticsearch/renderer/dslConsole.ts (this file: DSL_REQUEST_LINE_REGEX, parseDslRequestLine, parseDslBlocks)
 * 2. extensions/dialect-elasticsearch/renderer/dslRisk.ts (parseRequestLine, assessDslRisk)
 * 3. the search engine's adapter (parseConsoleRequestLine)
 */
export const DSL_REQUEST_LINE_REGEX = /^(GET|POST|PUT|DELETE|HEAD)\s+\/?(\S*)$/i;

export interface ParsedDslRequestLine {
  method: string;
  path: string;
  querystring?: string;
}

/**
 * Parses a single DSL console request line into its method, path, and optional querystring.
 * Strips leading slash and trailing slashes from path, and separates query parameters.
 * Returns null if the line does not strictly match the DSL request line pattern.
 */
export function parseDslRequestLine(line: string): ParsedDslRequestLine | null {
  const m = line.trim().match(DSL_REQUEST_LINE_REGEX);
  if (!m) return null;
  const [rawPath, querystring] = m[2].replace(/\/+$/, '').split('?');
  return {
    method: m[1].toUpperCase(),
    path: rawPath,
    querystring: querystring || undefined
  };
}

function isCommentOrBlankLine(trimmed: string): boolean {
  return trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('#');
}

/**
 * Splits a full DSL console document into discrete request blocks.
 * A block begins with an HTTP verb request line (`GET /path`) or the start of
 * the document, and ends before the next request line.
 *
 * A run of blank/comment lines immediately before a request line is treated as
 * that request's own leading comment (the Kibana DevTools console convention —
 * `# does X` documents the request below it, not the one above it) and is
 * attached to the block it precedes, not appended to the block before it.
 * Without this, such a comment silently became trailing text inside the
 * PREVIOUS block's JSON body, which `parseConsoleRequestLine` / `executeDsl`
 * can't strip (they only strip leading comments), so running that block threw
 * "Invalid JSON in DSL request body".
 */
export function parseDslBlocks(fullText: string): DslBlock[] {
  const lines = fullText.split('\n');
  const blocks: DslBlock[] = [];

  let currentStartLine = -1;
  let currentLines: string[] = [];
  let pendingLines: string[] = [];
  let pendingStartLine = -1;

  const flushBlock = (endLine: number) => {
    const raw = currentLines.join('\n').trim();
    if (raw.length > 0 && currentStartLine !== -1) {
      blocks.push({
        raw,
        startLine: currentStartLine,
        endLine
      });
    }
    currentLines = [];
    currentStartLine = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (DSL_REQUEST_LINE_REGEX.test(trimmed)) {
      if (currentStartLine !== -1) {
        flushBlock(pendingStartLine !== -1 ? pendingStartLine - 1 : i);
      }
      currentStartLine = pendingLines.length > 0 ? pendingStartLine : i + 1; // 1-indexed
      currentLines = [...pendingLines, line];
      pendingLines = [];
      pendingStartLine = -1;
    } else if (isCommentOrBlankLine(trimmed)) {
      // Buffer instead of committing yet — it might belong to the block that
      // follows rather than the one already in progress.
      if (pendingLines.length === 0) pendingStartLine = i + 1;
      pendingLines.push(line);
    } else {
      // Real (non-request) content: any buffered run belongs right here,
      // either as commentary inside the current block's body or, if no block
      // has started yet, as a leading comment on this bare-JSON block.
      if (currentStartLine === -1) {
        currentStartLine = pendingLines.length > 0 ? pendingStartLine : i + 1;
      }
      currentLines.push(...pendingLines, line);
      pendingLines = [];
      pendingStartLine = -1;
    }
  }

  if (currentStartLine !== -1) {
    currentLines.push(...pendingLines);
    flushBlock(lines.length);
  }

  return blocks;
}

/**
 * Finds the request block enclosing the current cursor line (1-indexed).
 * If no block encloses the cursor line, returns the first block or the whole text.
 */
export function getDslBlockAtLine(
  fullText: string,
  lineNumber: number
): { text: string; startLine?: number; endLine?: number } {
  const blocks = parseDslBlocks(fullText);
  if (blocks.length === 0) {
    return { text: fullText.trim() };
  }

  // Find block spanning lineNumber
  const matched = blocks.find(b => lineNumber >= b.startLine && lineNumber <= b.endLine);
  if (matched) {
    return { text: matched.raw, startLine: matched.startLine, endLine: matched.endLine };
  }

  // If cursor is on a blank line between blocks, find the closest preceding block
  const preceding = blocks.filter(b => b.endLine < lineNumber);
  if (preceding.length > 0) {
    const lastPreceding = preceding[preceding.length - 1];
    return {
      text: lastPreceding.raw,
      startLine: lastPreceding.startLine,
      endLine: lastPreceding.endLine
    };
  }

  return { text: blocks[0].raw, startLine: blocks[0].startLine, endLine: blocks[0].endLine };
}

/**
 * Formats a DSL script (single or multi-block) with consistent 2-space indentation
 * while preserving request lines (`GET /path`) and comments.
 */
export function formatDslText(fullText: string): string {
  const blocks = parseDslBlocks(fullText);
  if (blocks.length === 0) return fullText;

  const formattedBlocks = blocks.map(block => {
    const raw = block.raw;
    const firstNewline = raw.indexOf('\n');
    const firstLine = (firstNewline === -1 ? raw : raw.slice(0, firstNewline)).trim();
    const rest = firstNewline === -1 ? '' : raw.slice(firstNewline + 1).trim();

    if (DSL_REQUEST_LINE_REGEX.test(firstLine)) {
      if (!rest) return firstLine;
      try {
        const parsed = JSON.parse(rest);
        return `${firstLine}\n${JSON.stringify(parsed, null, 2)}`;
      } catch {
        return raw;
      }
    } else {
      try {
        const parsed = JSON.parse(raw);
        return JSON.stringify(parsed, null, 2);
      } catch {
        return raw;
      }
    }
  });

  return formattedBlocks.join('\n\n');
}
