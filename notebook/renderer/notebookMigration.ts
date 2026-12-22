import { decodeHtmlEntities } from '@tiptap/core';
import { Marked, Tokenizer } from 'marked';
import type {
  LegacyNotebookDocumentV1,
  NotebookDocumentV2,
  ProseMirrorDoc,
  ProseMirrorNode
} from '@ext/notebook/shared/notebookTypes';
import { createEmptyProseMirrorDoc } from '@ext/notebook/shared/notebookDocument';
import {
  isAllowedNotebookImageUri,
  isAllowedNotebookLinkUri,
  parseNotebookMarkdown,
  validateProseMirrorDoc
} from '@ext/notebook/renderer/notebookSchema';

export interface MigrationSourceCell {
  type: 'markdown' | 'query' | 'sql';
  text: string;
}

export type NotebookMigrationResult =
  { ok: true; doc: NotebookDocumentV2 } | { ok: false; error: string };

interface WalkableToken {
  type: string;
  raw?: string;
  text?: string;
  href?: string;
  tokens?: WalkableToken[];
  items?: WalkableToken[];
  header?: Array<{ tokens?: WalkableToken[] }>;
  rows?: Array<Array<{ tokens?: WalkableToken[] }>>;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function collapseWs(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function collectDocCorpus(doc: ProseMirrorDoc): {
  corpus: string;
  linkHrefs: string[];
  codeBlocks: Array<{ language: string | null; text: string }>;
  hrCount: number;
  hardBreakCount: number;
} {
  const blockParts: string[] = [];
  const linkHrefs: string[] = [];
  const codeBlocks: Array<{ language: string | null; text: string }> = [];
  let hrCount = 0;
  let hardBreakCount = 0;

  const collectInlineText = (node: ProseMirrorNode, buf: string[]) => {
    if (node.type === 'hardBreak') {
      hardBreakCount += 1;
      buf.push(' ');
      return;
    }
    if (node.type === 'image') {
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
      if (alt) blockParts.push(alt);
      if (src) linkHrefs.push(src);
      return;
    }
    if (typeof node.text === 'string' && node.text.length > 0) {
      buf.push(node.text);
    }
    if (Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (mark.type === 'link' && typeof mark.attrs?.href === 'string') {
          linkHrefs.push(mark.attrs.href);
        }
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        collectInlineText(child, buf);
      }
    }
  };

  const visit = (node: ProseMirrorNode) => {
    if (node.type === 'horizontalRule') {
      hrCount += 1;
      return;
    }
    if (node.type === 'codeBlock') {
      const text = (node.content ?? []).map(c => c.text ?? '').join('');
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : null;
      codeBlocks.push({ language: lang, text });
      if (text) blockParts.push(text);
      return;
    }
    if (node.type === 'image') {
      const alt = typeof node.attrs?.alt === 'string' ? node.attrs.alt : '';
      const src = typeof node.attrs?.src === 'string' ? node.attrs.src : '';
      if (alt) blockParts.push(alt);
      if (src) linkHrefs.push(src);
      return;
    }
    if (node.type === 'paragraph' || node.type === 'heading') {
      const buf: string[] = [];
      for (const child of node.content ?? []) {
        collectInlineText(child, buf);
      }
      if (buf.length > 0) blockParts.push(buf.join(''));
      return;
    }
    if (typeof node.text === 'string' && node.text.length > 0) {
      blockParts.push(node.text);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        visit(child);
      }
    }
  };

  for (const node of doc.content) {
    visit(node);
  }

  return {
    corpus: collapseWs(blockParts.join(' ')),
    linkHrefs,
    codeBlocks,
    hrCount,
    hardBreakCount
  };
}

function escapeTableCellPipes(line: string): string {
  let result = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\\' && i + 1 < line.length) {
      result += line[i] + line[i + 1];
      i += 2;
      continue;
    }
    if (line[i] !== '`') {
      result += line[i];
      i += 1;
      continue;
    }
    let openLen = 0;
    while (i + openLen < line.length && line[i + openLen] === '`') openLen += 1;
    let j = i + openLen;
    let closed = false;
    while (j < line.length) {
      if (line[j] !== '`') {
        j += 1;
        continue;
      }
      let closeLen = 0;
      while (j + closeLen < line.length && line[j + closeLen] === '`') closeLen += 1;
      if (closeLen === openLen) {
        const inner = line.slice(i + openLen, j).replace(/\\\||\|/g, m => (m === '|' ? '\\|' : m));
        result += `${line.slice(i, i + openLen)}${inner}${line.slice(j, j + closeLen)}`;
        i = j + closeLen;
        closed = true;
        break;
      }
      j += closeLen;
    }
    if (!closed) {
      result += line.slice(i, i + openLen);
      i += openLen;
    }
  }
  return result;
}

function createReferenceMarked(): Marked {
  const instance = new Marked({ gfm: true, breaks: false });
  const baseTable = Tokenizer.prototype.table;
  // Match TableKit's pipe-in-codespan handling so `| a \| b |` / `` `string | undefined` `` isn't split mid-codespan.
  instance.use({
    tokenizer: {
      table(src: string) {
        const origLines = src.split('\n');
        if (
          origLines.length < 2 ||
          !origLines[0].includes('|') ||
          !/^[ \t|:]*-[ \t|:-]*$/.test(origLines[1]) ||
          !origLines[1].includes('|')
        ) {
          return false;
        }
        const blankIdx = src.indexOf('\n\n');
        const candidate = blankIdx >= 0 ? src.slice(0, blankIdx) : src;
        const rest = blankIdx >= 0 ? src.slice(blankIdx) : '';
        const preprocessed = candidate
          .split('\n')
          .map(line =>
            line.includes('|') && line.includes('`') ? escapeTableCellPipes(line) : line
          )
          .join('\n');
        if (preprocessed === candidate) {
          return false;
        }
        const tok = baseTable.call(this, preprocessed + rest);
        if (!tok || !tok.raw) {
          return false;
        }
        const trailingNl = tok.raw.match(/\n*$/)?.[0] ?? '';
        const body = tok.raw.slice(0, tok.raw.length - trailingNl.length);
        const lineCount = body.split('\n').length;
        tok.raw = `${origLines.slice(0, lineCount).join('\n')}${trailingNl}`;
        return tok;
      }
    }
  });
  return instance;
}

function collectExpectedMarkdownFragments(markdown: string): {
  fragments: string[];
  uris: string[];
  hrCount: number;
  brCount: number;
} {
  const marked = createReferenceMarked();
  const tokens = marked.lexer(markdown) as unknown as WalkableToken[];
  const fragments: string[] = [];
  const uris: string[] = [];
  let hrCount = 0;
  let brCount = 0;

  const pushNonEmpty = (value: string | undefined) => {
    if (!value) return;
    const normalized = collapseWs(value);
    if (normalized) fragments.push(normalized);
  };

  const pushUri = (value: string | undefined) => {
    if (!value) return;
    const trimmed = value.trim();
    if (trimmed) uris.push(trimmed);
  };

  const walk = (token: WalkableToken) => {
    switch (token.type) {
      case 'space':
      case 'checkbox':
        return;
      case 'br':
        brCount += 1;
        return;
      case 'hr':
        hrCount += 1;
        return;
      case 'code':
        pushNonEmpty(token.text);
        return;
      case 'codespan':
        pushNonEmpty(token.text);
        return;
      case 'html':
      case 'def':
        pushNonEmpty(token.raw);
        return;
      case 'escape':
        pushNonEmpty(token.text);
        return;
      case 'image':
        if (isAllowedNotebookImageUri(token.href)) {
          pushNonEmpty(token.text);
          pushUri(token.href);
        } else {
          pushNonEmpty(token.raw ?? token.text);
        }
        return;
      case 'link':
        if (!isAllowedNotebookLinkUri(token.href)) {
          pushNonEmpty(token.raw ?? token.text);
          return;
        }
        if (Array.isArray(token.tokens)) {
          for (const child of token.tokens) walk(child);
        } else {
          pushNonEmpty(token.text);
        }
        pushUri(token.href);
        return;
      case 'text':
        if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          for (const child of token.tokens) walk(child);
          return;
        }
        if (token.raw === '&nbsp;' || token.text === '&nbsp;' || token.text === '\u00A0') {
          return;
        }
        pushNonEmpty(decodeHtmlEntities(token.text ?? ''));
        return;
      case 'table':
        for (const cell of token.header ?? []) {
          for (const child of cell.tokens ?? []) walk(child);
        }
        for (const row of token.rows ?? []) {
          for (const cell of row) {
            for (const child of cell.tokens ?? []) walk(child);
          }
        }
        return;
      default:
        if (Array.isArray(token.tokens) && token.tokens.length > 0) {
          for (const child of token.tokens) walk(child);
          return;
        }
        if (Array.isArray(token.items) && token.items.length > 0) {
          for (const item of token.items) walk(item);
          return;
        }
        pushNonEmpty(token.raw ?? token.text);
    }
  };

  for (const token of tokens) {
    walk(token);
  }
  return { fragments, uris, hrCount, brCount };
}

/**
 * Fail-closed verification that converting v1 cells into a v2 ProseMirror
 * document dropped neither SQL cell text nor Markdown tokens/text.
 */
export function verifyTextPreserved(
  sourceCells: MigrationSourceCell[],
  migrated: NotebookDocumentV2
): { ok: true } | { ok: false; error: string } {
  const { corpus, linkHrefs, codeBlocks, hrCount, hardBreakCount } = collectDocCorpus(migrated.doc);

  // Check SQL / query cells verbatim against codeBlock(sql) nodes in order.
  let codeBlockCursor = 0;
  for (const cell of sourceCells) {
    if (cell.type !== 'query' && cell.type !== 'sql') continue;
    let matched = false;
    while (codeBlockCursor < codeBlocks.length) {
      const candidate = codeBlocks[codeBlockCursor];
      codeBlockCursor += 1;
      if (candidate.language === 'sql' && candidate.text === cell.text) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      return { ok: false, error: 'Notebook migration failed to preserve query cell content' };
    }
  }

  // Check every markdown leaf fragment, link/image URI, and horizontal rule survived in the migrated doc.
  let expectedHrCount = 0;
  let expectedBrCount = 0;
  for (const cell of sourceCells) {
    if (cell.type !== 'markdown' || cell.text.trim().length === 0) continue;
    const expected = collectExpectedMarkdownFragments(cell.text);
    expectedHrCount += expected.hrCount;
    expectedBrCount += expected.brCount;
    for (const fragment of expected.fragments) {
      if (!corpus.includes(fragment)) {
        return {
          ok: false,
          error: 'Notebook migration failed to preserve all Markdown text'
        };
      }
    }
    for (const uri of expected.uris) {
      if (!linkHrefs.includes(uri) && !corpus.includes(uri)) {
        return {
          ok: false,
          error: 'Notebook migration failed to preserve all Markdown links'
        };
      }
    }
  }

  if (hrCount < expectedHrCount) {
    return {
      ok: false,
      error: 'Notebook migration failed to preserve horizontal rules'
    };
  }
  if (hardBreakCount < expectedBrCount) {
    return {
      ok: false,
      error: 'Notebook migration failed to preserve line breaks'
    };
  }

  return { ok: true };
}

/**
 * Migrate a v1 notebook JSON object (either canonical `{ version: 1, metadata, cells }`
 * or legacy DB-menu `{ cells: [{ type: 'sql', content }], metadata }`) into a v2
 * ProseMirror notebook document. Fails closed on unknown cell types, missing text,
 * schema mismatches, or lossy conversion.
 */
export function migrateNotebookV1ToV2(
  raw: LegacyNotebookDocumentV1,
  options?: { documentName?: string; fallbackTitle?: string; now?: string }
): NotebookMigrationResult {
  if (!Array.isArray(raw.cells)) {
    return { ok: false, error: 'The notebook has no cell list' };
  }

  const now = options?.now ?? new Date().toISOString();
  const title =
    nonEmptyString(options?.documentName) ??
    nonEmptyString(raw.metadata?.title) ??
    nonEmptyString(raw.title) ??
    nonEmptyString(options?.fallbackTitle) ??
    'Untitled Notebook';
  const createdAt = nonEmptyString(raw.metadata?.createdAt) ?? now;
  const updatedAt = nonEmptyString(raw.metadata?.updatedAt) ?? now;

  const sourceCells: MigrationSourceCell[] = [];
  const docContent: ProseMirrorNode[] = [];

  for (const cell of raw.cells) {
    if (typeof cell !== 'object' || cell === null || Array.isArray(cell)) {
      return { ok: false, error: 'Notebook contains an invalid cell entry' };
    }
    if (cell.type !== 'markdown' && cell.type !== 'query' && cell.type !== 'sql') {
      return { ok: false, error: `Unsupported notebook cell type: ${String(cell.type)}` };
    }

    const cellText =
      typeof cell.source === 'string'
        ? cell.source
        : typeof cell.content === 'string'
          ? cell.content
          : null;
    if (cellText === null) {
      return { ok: false, error: 'Notebook cell is missing text content' };
    }

    sourceCells.push({ type: cell.type, text: cellText });

    if (cell.type === 'query' || cell.type === 'sql') {
      docContent.push({
        type: 'codeBlock',
        attrs: { language: 'sql' },
        ...(cellText ? { content: [{ type: 'text', text: cellText }] } : {})
      });
    } else if (cellText.trim().length > 0) {
      const parsed = parseNotebookMarkdown(cellText);
      docContent.push(...parsed.content);
    }
  }

  const finalDoc: ProseMirrorDoc =
    docContent.length > 0 ? { type: 'doc', content: docContent } : createEmptyProseMirrorDoc();

  const schemaCheck = validateProseMirrorDoc(finalDoc);
  if (!schemaCheck.ok) {
    return { ok: false, error: schemaCheck.error };
  }

  const migrated: NotebookDocumentV2 = {
    version: 2,
    title,
    doc: finalDoc,
    createdAt,
    updatedAt
  };

  const textCheck = verifyTextPreserved(sourceCells, migrated);
  if (!textCheck.ok) {
    return { ok: false, error: textCheck.error };
  }

  return { ok: true, doc: migrated };
}
