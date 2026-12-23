import type { ProseMirrorDoc, ProseMirrorMark, ProseMirrorNode } from './notebookTypes';

export interface NotebookSnapshotRef {
  name: string;
  content: string;
}

type CanonicalInline = { kind: 'text'; text: string; marks: string[] } | { kind: 'hardBreak' };

type CanonicalBlock =
  | { kind: 'paragraph'; inlines: CanonicalInline[] }
  | { kind: 'heading'; level: number; inlines: CanonicalInline[] }
  | { kind: 'codeBlock'; language: string | null; text: string }
  | { kind: 'horizontalRule' }
  | { kind: 'blockquote'; blocks: CanonicalBlock[] }
  | { kind: 'bulletList'; items: CanonicalBlock[][] }
  | { kind: 'orderedList'; start: number; items: CanonicalBlock[][] }
  | { kind: 'taskList'; items: Array<{ checked: boolean; blocks: CanonicalBlock[] }> }
  | { kind: 'image'; src: string; alt: string };

interface V1CellInput {
  type?: unknown;
  source?: unknown;
  content?: unknown;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeDocAttrs(
  attrs: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  const entries = Object.entries(attrs)
    .filter(
      ([key, value]) =>
        value !== undefined &&
        !((key === 'blockTextColor' || key === 'blockBackground') && value === null)
    )
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalizeDocMarks(marks: ProseMirrorMark[] | undefined): ProseMirrorMark[] | undefined {
  if (!marks || marks.length === 0) return undefined;
  return marks
    .map(mark => {
      const attrs = normalizeDocAttrs(mark.attrs);
      return attrs ? { type: mark.type, attrs } : { type: mark.type };
    })
    .sort((a, b) => {
      const typeCmp = a.type.localeCompare(b.type);
      if (typeCmp !== 0) return typeCmp;
      return JSON.stringify(a.attrs ?? {}).localeCompare(JSON.stringify(b.attrs ?? {}));
    });
}

function normalizeDocNode(node: ProseMirrorNode): ProseMirrorNode {
  const out: ProseMirrorNode = { type: node.type };
  const rawAttrs =
    (node.type === 'pageBlock' || node.type === 'pageLink') && node.attrs?.title === undefined
      ? { ...node.attrs, title: 'Untitled' }
      : node.attrs;
  const attrs = normalizeDocAttrs(rawAttrs);
  if (attrs) out.attrs = attrs;
  if (typeof node.text === 'string') out.text = node.text;
  const marks = normalizeDocMarks(node.marks);
  if (marks) out.marks = marks;
  if (Array.isArray(node.content) && node.content.length > 0) {
    out.content = node.content.map(normalizeDocNode);
  }
  return out;
}

function isEmptyV2Doc(doc: ProseMirrorDoc): boolean {
  if (doc.content.length === 0) return true;
  if (doc.content.length === 1 && doc.content[0].type === 'paragraph') {
    const first = doc.content[0];
    if (first.attrs?.blockTextColor || first.attrs?.blockBackground) {
      return false;
    }
    return !first.content || first.content.length === 0;
  }
  return false;
}

function areV2RecordsEquivalent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (!isObjectRecord(a.doc) || !isObjectRecord(b.doc)) return false;
  if (a.doc.type !== 'doc' || b.doc.type !== 'doc') return false;
  if (!Array.isArray(a.doc.content) || !Array.isArray(b.doc.content)) return false;
  const docA = a.doc as unknown as ProseMirrorDoc;
  const docB = b.doc as unknown as ProseMirrorDoc;
  if (isEmptyV2Doc(docA) && isEmptyV2Doc(docB)) return true;
  return JSON.stringify(normalizeDocNode(docA)) === JSON.stringify(normalizeDocNode(docB));
}

function normalizeV1Cell(cell: unknown): { type: 'markdown' | 'sql'; text: string } | null {
  if (!isObjectRecord(cell)) return null;
  const raw = cell as V1CellInput;
  const cellType =
    raw.type === 'markdown'
      ? 'markdown'
      : raw.type === 'query' || raw.type === 'sql'
        ? 'sql'
        : null;
  if (!cellType) return null;
  const text =
    typeof raw.source === 'string'
      ? raw.source
      : typeof raw.content === 'string'
        ? raw.content
        : null;
  if (text === null) return null;
  return { type: cellType, text };
}

function areV1RecordsEquivalent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  if (!Array.isArray(a.cells) || !Array.isArray(b.cells)) return false;
  if (a.cells.length !== b.cells.length) return false;
  for (let i = 0; i < a.cells.length; i += 1) {
    const cellA = normalizeV1Cell(a.cells[i]);
    const cellB = normalizeV1Cell(b.cells[i]);
    if (!cellA || !cellB) return false;
    if (cellA.type !== cellB.type || cellA.text !== cellB.text) return false;
  }
  return true;
}

function mergeAdjacentInlines(inlines: CanonicalInline[]): CanonicalInline[] {
  const merged: CanonicalInline[] = [];
  for (const item of inlines) {
    if (item.kind === 'text' && item.text.length === 0) continue;
    const prev = merged[merged.length - 1];
    if (
      item.kind === 'text' &&
      prev?.kind === 'text' &&
      prev.marks.length === item.marks.length &&
      prev.marks.every((m, idx) => m === item.marks[idx])
    ) {
      prev.text += item.text;
    } else {
      merged.push(item.kind === 'text' ? { ...item, marks: [...item.marks] } : item);
    }
  }
  return merged;
}

function normalizeV2Mark(mark: ProseMirrorMark): string | null {
  if (
    mark.type === 'bold' ||
    mark.type === 'italic' ||
    mark.type === 'strike' ||
    mark.type === 'code'
  ) {
    return mark.type;
  }
  if (mark.type === 'link') {
    const href = typeof mark.attrs?.href === 'string' ? mark.attrs.href : '';
    return `link:${href}`;
  }
  return null;
}

function canonicalizeV2Inlines(nodes: ProseMirrorNode[] | undefined): CanonicalInline[] | null {
  if (!nodes || nodes.length === 0) return [];
  const out: CanonicalInline[] = [];
  for (const node of nodes) {
    if (node.type === 'hardBreak') {
      out.push({ kind: 'hardBreak' });
      continue;
    }
    if (node.type === 'text') {
      const marks: string[] = [];
      for (const mark of node.marks ?? []) {
        const normalized = normalizeV2Mark(mark);
        if (!normalized) return null;
        marks.push(normalized);
      }
      marks.sort();
      out.push({ kind: 'text', text: node.text ?? '', marks });
      continue;
    }
    return null;
  }
  return mergeAdjacentInlines(out);
}

function canonicalizeV2Blocks(nodes: ProseMirrorNode[]): CanonicalBlock[] | null {
  const blocks: CanonicalBlock[] = [];
  for (const node of nodes) {
    if (node.attrs?.blockTextColor || node.attrs?.blockBackground) {
      return null;
    }
    switch (node.type) {
      case 'paragraph': {
        const inlines = canonicalizeV2Inlines(node.content);
        if (!inlines) return null;
        blocks.push({ kind: 'paragraph', inlines });
        break;
      }
      case 'heading': {
        const level = typeof node.attrs?.level === 'number' ? node.attrs.level : 1;
        const inlines = canonicalizeV2Inlines(node.content);
        if (!inlines) return null;
        blocks.push({ kind: 'heading', level, inlines });
        break;
      }
      case 'codeBlock': {
        const language =
          typeof node.attrs?.language === 'string' && node.attrs.language.length > 0
            ? node.attrs.language
            : null;
        const text = (node.content ?? []).map(c => c.text ?? '').join('');
        blocks.push({ kind: 'codeBlock', language, text });
        break;
      }
      case 'horizontalRule':
        blocks.push({ kind: 'horizontalRule' });
        break;
      case 'blockquote': {
        const inner = canonicalizeV2Blocks(node.content ?? []);
        if (!inner) return null;
        blocks.push({ kind: 'blockquote', blocks: inner });
        break;
      }
      case 'bulletList': {
        const items: CanonicalBlock[][] = [];
        for (const item of node.content ?? []) {
          if (item.type !== 'listItem') return null;
          const inner = canonicalizeV2Blocks(item.content ?? []);
          if (!inner) return null;
          items.push(inner);
        }
        blocks.push({ kind: 'bulletList', items });
        break;
      }
      case 'orderedList': {
        const start = typeof node.attrs?.start === 'number' ? node.attrs.start : 1;
        const items: CanonicalBlock[][] = [];
        for (const item of node.content ?? []) {
          if (item.type !== 'listItem') return null;
          const inner = canonicalizeV2Blocks(item.content ?? []);
          if (!inner) return null;
          items.push(inner);
        }
        blocks.push({ kind: 'orderedList', start, items });
        break;
      }
      case 'taskList': {
        const items: Array<{ checked: boolean; blocks: CanonicalBlock[] }> = [];
        for (const item of node.content ?? []) {
          if (item.type !== 'taskItem') return null;
          const inner = canonicalizeV2Blocks(item.content ?? []);
          if (!inner) return null;
          items.push({ checked: Boolean(item.attrs?.checked), blocks: inner });
        }
        blocks.push({ kind: 'taskList', items });
        break;
      }
      case 'image':
        blocks.push({
          kind: 'image',
          src: typeof node.attrs?.src === 'string' ? node.attrs.src : '',
          alt: typeof node.attrs?.alt === 'string' ? node.attrs.alt : ''
        });
        break;
      default:
        return null;
    }
  }
  return blocks;
}

function extractUriScheme(rawUri: string): string | null {
  let cleaned = '';
  for (let i = 0; i < rawUri.length; i += 1) {
    const code = rawUri.charCodeAt(i);
    if (code > 32 && code !== 127) cleaned += rawUri[i];
  }
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  return match ? `${match[1].toLowerCase()}:` : null;
}

function isAllowedHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  const scheme = extractUriScheme(trimmed);
  if (!scheme) return true;
  return scheme === 'http:' || scheme === 'https:' || scheme === 'mailto:';
}

function isAllowedImgSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  const scheme = extractUriScheme(trimmed);
  return scheme === 'http:' || scheme === 'https:';
}

function isAlphaNum(ch: string | undefined): boolean {
  return ch !== undefined && /[a-zA-Z0-9]/.test(ch);
}

function findClosingDelimiter(
  text: string,
  from: number,
  delim: string,
  wordBoundary: boolean
): number {
  for (let i = from; i <= text.length - delim.length; i += 1) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i += 1;
      continue;
    }
    if (text.startsWith(delim, i)) {
      if (i === from) continue;
      if (wordBoundary && isAlphaNum(text[i + delim.length])) continue;
      return i;
    }
  }
  return -1;
}

function parseInlineMarkdown(text: string, activeMarks: string[] = []): CanonicalInline[] | null {
  const out: CanonicalInline[] = [];
  let i = 0;

  const pushText = (chunk: string, extraMarks: string[] = []) => {
    if (!chunk) return;
    const marks = [...new Set([...activeMarks, ...extraMarks])].sort();
    out.push({ kind: 'text', text: chunk, marks });
  };

  while (i < text.length) {
    const ch = text[i];

    // Escaped ASCII punctuation
    if (
      ch === '\\' &&
      i + 1 < text.length &&
      /[!"#$%&'()*+,-./:;<=>?@[\\\]^_`{|}~]/.test(text[i + 1])
    ) {
      pushText(text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code span
    if (ch === '`') {
      let openLen = 0;
      while (i + openLen < text.length && text[i + openLen] === '`') openLen += 1;
      let j = i + openLen;
      let matched = false;
      while (j < text.length) {
        if (text[j] !== '`') {
          j += 1;
          continue;
        }
        let closeLen = 0;
        while (j + closeLen < text.length && text[j + closeLen] === '`') closeLen += 1;
        if (closeLen === openLen) {
          let inner = text.slice(i + openLen, j);
          if (
            inner.length >= 2 &&
            inner.startsWith(' ') &&
            inner.endsWith(' ') &&
            inner.trim().length > 0
          ) {
            inner = inner.slice(1, -1);
          }
          pushText(inner, ['code']);
          i = j + closeLen;
          matched = true;
          break;
        }
        j += closeLen;
      }
      if (matched) continue;
      pushText(text.slice(i, i + openLen));
      i += openLen;
      continue;
    }

    // Bail on inline images or reference-style links so complex cases fail closed
    if (ch === '!' && text[i + 1] === '[') return null;
    if (ch === '[') {
      const closeBracket = text.indexOf(']', i + 1);
      if (closeBracket > i && text[closeBracket + 1] === '(') {
        const closeParen = text.indexOf(')', closeBracket + 2);
        if (closeParen > closeBracket + 1) {
          const label = text.slice(i + 1, closeBracket);
          const href = text.slice(closeBracket + 2, closeParen).trim();
          if (label.includes('[') || href.includes(' ') || !isAllowedHref(href)) return null;
          const inner = parseInlineMarkdown(label, [...activeMarks, `link:${href}`]);
          if (!inner) return null;
          out.push(...inner);
          i = closeParen + 1;
          continue;
        }
      }
      return null;
    }

    // Delimiters: **, __, ~~, *, _
    const two = text.slice(i, i + 2);
    if (two === '**' || two === '__' || two === '~~') {
      const wordBoundary = two === '__';
      if (!wordBoundary || !isAlphaNum(text[i - 1])) {
        const close = findClosingDelimiter(text, i + 2, two, wordBoundary);
        if (close > i + 2) {
          const mark = two === '~~' ? 'strike' : 'bold';
          const inner = parseInlineMarkdown(text.slice(i + 2, close), [...activeMarks, mark]);
          if (!inner) return null;
          out.push(...inner);
          i = close + 2;
          continue;
        }
      }
    }

    if (ch === '*' || ch === '_') {
      const wordBoundary = ch === '_';
      if (!wordBoundary || !isAlphaNum(text[i - 1])) {
        const close = findClosingDelimiter(text, i + 1, ch, wordBoundary);
        if (close > i + 1) {
          const inner = parseInlineMarkdown(text.slice(i + 1, close), [...activeMarks, 'italic']);
          if (!inner) return null;
          out.push(...inner);
          i = close + 1;
          continue;
        }
      }
    }

    pushText(ch);
    i += 1;
  }

  return mergeAdjacentInlines(out);
}

function isBlockStarter(line: string): boolean {
  return (
    /^ {0,3}(#{1,6})(?:[ \t]+|$)/.test(line) ||
    /^ {0,3}(`{3,}|~{3,})/.test(line) ||
    /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line) ||
    /^ {0,3}>/.test(line) ||
    /^ {0,3}[-*+] /.test(line) ||
    /^ {0,3}\d+[.)] /.test(line)
  );
}

function parseMarkdownToCanonicalBlocks(markdown: string): CanonicalBlock[] | null {
  const normalized = markdown.replace(/\r\n?/g, '\n');
  if (/<[a-zA-Z!/]|&[a-zA-Z0-9#]+;|^\s*\[[^\]]+\]:/m.test(normalized)) {
    return null;
  }

  const lines = normalized.split('\n');
  const blocks: CanonicalBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[1];
      const fenceChar = fence[0];
      const info = fenceMatch[2].trim();
      const lang = info ? info.split(/\s+/)[0] : null;
      i += 1;
      const body: string[] = [];
      const closeRe = new RegExp(`^ {0,3}${fenceChar}{${fence.length},}\\s*$`);
      while (i < lines.length && !closeRe.test(lines[i])) {
        body.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'codeBlock', language: lang, text: body.join('\n') });
      continue;
    }

    // Horizontal rule (before bullet list so `---` isn't misread)
    if (/^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: 'horizontalRule' });
      i += 1;
      continue;
    }

    // ATX heading
    const headingMatch = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*#*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawText = (headingMatch[2] ?? '').trim();
      const inlines = parseInlineMarkdown(rawText);
      if (!inlines) return null;
      blocks.push({ kind: 'heading', level, inlines });
      i += 1;
      continue;
    }

    // Blockquote
    if (/^ {0,3}>/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^ {0,3}> ?/, ''));
        i += 1;
      }
      const inner = parseMarkdownToCanonicalBlocks(quoteLines.join('\n'));
      if (!inner) return null;
      blocks.push({ kind: 'blockquote', blocks: inner });
      continue;
    }

    // Bullet / task list (single-line items; bail on indented nested lines)
    if (/^ {0,3}[-*+] /.test(line)) {
      const taskItems: Array<{ checked: boolean; blocks: CanonicalBlock[] }> = [];
      const bulletItems: CanonicalBlock[][] = [];
      let sawTask = false;
      let sawPlain = false;

      while (i < lines.length && /^ {0,3}[-*+] /.test(lines[i])) {
        if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) return null;
        const itemText = lines[i].replace(/^ {0,3}[-*+] /, '');
        const taskMatch = /^\[([ xX])\] (.*)$/.exec(itemText);
        if (taskMatch) {
          sawTask = true;
          const inlines = parseInlineMarkdown(taskMatch[2]);
          if (!inlines) return null;
          taskItems.push({
            checked: taskMatch[1].toLowerCase() === 'x',
            blocks: [{ kind: 'paragraph', inlines }]
          });
        } else {
          sawPlain = true;
          const inlines = parseInlineMarkdown(itemText);
          if (!inlines) return null;
          bulletItems.push([{ kind: 'paragraph', inlines }]);
        }
        i += 1;
      }
      if (sawTask && sawPlain) return null;
      if (sawTask) blocks.push({ kind: 'taskList', items: taskItems });
      else blocks.push({ kind: 'bulletList', items: bulletItems });
      continue;
    }

    // Ordered list (single-line items)
    const olFirst = /^ {0,3}(\d+)[.)] /.exec(line);
    if (olFirst) {
      const start = Number(olFirst[1]);
      const items: CanonicalBlock[][] = [];
      while (i < lines.length && /^ {0,3}\d+[.)] /.test(lines[i])) {
        if (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) return null;
        const itemText = lines[i].replace(/^ {0,3}\d+[.)] /, '');
        const inlines = parseInlineMarkdown(itemText);
        if (!inlines) return null;
        items.push([{ kind: 'paragraph', inlines }]);
        i += 1;
      }
      blocks.push({ kind: 'orderedList', start, items });
      continue;
    }

    // Paragraph (or standalone image)
    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== '' && !isBlockStarter(lines[i])) {
      if (lines[i].includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|/.test(lines[i + 1])) {
        return null;
      }
      paraLines.push(lines[i]);
      i += 1;
    }
    if (paraLines.length > 1) return null;
    const paraText = paraLines[0].trim();
    const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)\)$/.exec(paraText);
    if (imgMatch && isAllowedImgSrc(imgMatch[2])) {
      blocks.push({ kind: 'image', src: imgMatch[2], alt: imgMatch[1] });
      continue;
    }
    const inlines = parseInlineMarkdown(paraText);
    if (!inlines) return null;
    blocks.push({ kind: 'paragraph', inlines });
  }

  return blocks;
}

function canonicalizeV1Cells(cells: unknown[]): CanonicalBlock[] | null {
  const blocks: CanonicalBlock[] = [];
  for (const rawCell of cells) {
    const cell = normalizeV1Cell(rawCell);
    if (!cell) return null;
    if (cell.type === 'sql') {
      blocks.push({ kind: 'codeBlock', language: 'sql', text: cell.text });
    } else if (cell.text.trim().length > 0) {
      const parsed = parseMarkdownToCanonicalBlocks(cell.text);
      if (!parsed) return null;
      blocks.push(...parsed);
    }
  }
  return blocks;
}

function areV2AndV1Equivalent(
  v2Record: Record<string, unknown>,
  v1Record: Record<string, unknown>
): boolean {
  if (
    !isObjectRecord(v2Record.doc) ||
    v2Record.doc.type !== 'doc' ||
    !Array.isArray(v2Record.doc.content)
  ) {
    return false;
  }
  if (!Array.isArray(v1Record.cells)) return false;

  const v2Doc = v2Record.doc as unknown as ProseMirrorDoc;
  const v1Blocks = canonicalizeV1Cells(v1Record.cells);
  if (!v1Blocks) return false;

  if (isEmptyV2Doc(v2Doc) && v1Blocks.length === 0) return true;
  const v2Blocks = canonicalizeV2Blocks(v2Doc.content);
  if (!v2Blocks) return false;

  return JSON.stringify(v2Blocks) === JSON.stringify(v1Blocks);
}

function detectVersion(record: Record<string, unknown>): 1 | 2 | 'other' {
  if (record.version === 2) return 2;
  if ('cells' in record && Array.isArray(record.cells)) return 1;
  return 'other';
}

/**
 * Checks whether two notebook snapshots represent identical document name and content,
 * ignoring metadata timestamps and accounting for v1-to-v2 lossless conversions.
 * Fails closed (`false`) whenever equivalence cannot be proven with certainty.
 */
export function areNotebookSnapshotsEquivalent(
  a: NotebookSnapshotRef,
  b: NotebookSnapshotRef
): boolean {
  if (a.name !== b.name) return false;
  if (a.content === b.content) return true;

  let parsedA: unknown;
  let parsedB: unknown;
  try {
    parsedA = JSON.parse(a.content);
    parsedB = JSON.parse(b.content);
  } catch {
    return false;
  }
  if (!isObjectRecord(parsedA) || !isObjectRecord(parsedB)) return false;

  const verA = detectVersion(parsedA);
  const verB = detectVersion(parsedB);

  if (verA === 2 && verB === 2) return areV2RecordsEquivalent(parsedA, parsedB);
  if (verA === 1 && verB === 1) return areV1RecordsEquivalent(parsedA, parsedB);
  if (verA === 2 && verB === 1) return areV2AndV1Equivalent(parsedA, parsedB);
  if (verA === 1 && verB === 2) return areV2AndV1Equivalent(parsedB, parsedA);
  return false;
}
