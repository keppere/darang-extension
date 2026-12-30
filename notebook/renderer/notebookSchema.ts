import {
  Mark,
  Node,
  flattenExtensions,
  getSchema,
  nodeInputRule,
  type AnyExtension,
  type Extension,
  type JSONContent,
  type MarkdownToken
} from '@tiptap/core';
import { Image } from '@tiptap/extension-image';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Table, TableKit } from '@tiptap/extension-table';
import { Markdown, MarkdownManager } from '@tiptap/markdown';
import { StarterKit } from '@tiptap/starter-kit';
import { Lexer, Marked, marked, type Token, type TokensList } from 'marked';
import type { ProseMirrorDoc, ProseMirrorNode } from '@ext/notebook/shared/notebookTypes';
import {
  createEmptyProseMirrorDoc,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import {
  NotebookBlockColors,
  NotebookTextColor,
  NotebookTextHighlight
} from '@ext/notebook/renderer/notebookColorExtensions';
import {
  PageBlockNode,
  PageLinkNode,
  isPageRefNodeTypeName
} from '@ext/notebook/renderer/pageBlockNode';
import { errorMessage } from '@shared/utils/errors';

export { createEmptyProseMirrorDoc };

const ALLOWED_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const ALLOWED_IMAGE_SCHEMES = new Set(['http:', 'https:']);
const EMPTY_PARAGRAPH_MARKDOWN = '&nbsp;';
const NBSP_CHAR = '\u00A0';

const BLOCK_TOKEN_TYPES = new Set([
  'space',
  'paragraph',
  'heading',
  'blockquote',
  'code',
  'hr',
  'list',
  'list_item',
  'table',
  'taskList',
  'taskItem',
  'text',
  'checkbox'
]);

const INLINE_TOKEN_TYPES = new Set([
  'text',
  'escape',
  'strong',
  'em',
  'del',
  'codespan',
  'br',
  'link',
  'image',
  'checkbox'
]);

interface MutableToken {
  type: string;
  raw?: string;
  text?: string;
  href?: string;
  title?: string;
  depth?: number;
  block?: boolean;
  tokens?: MutableToken[];
  items?: MutableToken[];
  nestedTokens?: MutableToken[];
  header?: Array<{ tokens?: MutableToken[] }>;
  rows?: Array<Array<{ tokens?: MutableToken[] }>>;
}

function extractScheme(rawUri: string): string | null {
  // Strip ASCII control characters & whitespace so obfuscated schemes like "java\tscript:" are caught.
  let cleaned = '';
  for (let i = 0; i < rawUri.length; i += 1) {
    const code = rawUri.charCodeAt(i);
    if (code > 32 && code !== 127) cleaned += rawUri[i];
  }
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(cleaned);
  return match ? `${match[1].toLowerCase()}:` : null;
}

const BARE_DOMAIN_RE =
  /^(?!\/)(?:localhost(?::\d+)?|[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?::\d+)?)(?:[/?#].*)?$/;

/** Prepend `https://` to bare domains typed in the link box while leaving schemes and relative paths untouched. */
export function normalizeNotebookLinkInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (BARE_DOMAIN_RE.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

/** Whether a link href is safe to keep as a clickable link in a notebook. */
export function isAllowedNotebookLinkUri(uri: string | undefined | null): boolean {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  const scheme = extractScheme(trimmed);
  if (scheme) return ALLOWED_LINK_SCHEMES.has(scheme);
  return true;
}

/** Whether an image src is allowed in a notebook (`http:` / `https:` only; `data:` blocked). */
export function isAllowedNotebookImageUri(uri: string | undefined | null): boolean {
  if (typeof uri !== 'string') return false;
  const trimmed = uri.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  const scheme = extractScheme(trimmed);
  return scheme !== null && ALLOWED_IMAGE_SCHEMES.has(scheme);
}

function trimTrailingNewlines(raw: string): string {
  return raw.replace(/[\r\n]+$/, '');
}

function literalTextToken(raw: string): MutableToken {
  return { type: 'escape', raw, text: raw };
}

function literalParagraphToken(raw: string): MutableToken {
  const trimmed = trimTrailingNewlines(raw);
  if (!trimmed) return { type: 'space', raw };
  return {
    type: 'paragraph',
    raw,
    text: trimmed,
    tokens: [literalTextToken(trimmed)]
  };
}

function normalizeInlineTokenList(tokens: MutableToken[]): MutableToken[] {
  return tokens.map(token => {
    if (token.type === 'html' || !INLINE_TOKEN_TYPES.has(token.type)) {
      const raw = token.raw ?? token.text ?? '';
      return literalTextToken(raw);
    }
    if (Array.isArray(token.tokens)) {
      return { ...token, tokens: normalizeInlineTokenList(token.tokens) };
    }
    return token;
  });
}

function normalizeBlockTokenList(
  tokens: MutableToken[],
  inlineLex: (src: string) => MutableToken[]
): MutableToken[] {
  return tokens.map(token => {
    if (token.type === 'html') {
      return literalParagraphToken(token.raw ?? token.text ?? '');
    }
    if (token.type === 'def') {
      const raw = token.raw ?? '';
      const trimmed = trimTrailingNewlines(raw);
      if (!trimmed) return { type: 'space', raw };
      const prefixMatch = /^(\s*\[[^\]]+\]:\s*)/.exec(trimmed);
      if (prefixMatch) {
        const prefix = prefixMatch[1];
        const rest = trimmed.slice(prefix.length);
        return {
          type: 'paragraph',
          raw,
          text: trimmed,
          tokens: [
            literalTextToken(prefix),
            ...(rest ? normalizeInlineTokenList(inlineLex(rest)) : [])
          ]
        };
      }
      return literalParagraphToken(raw);
    }
    if (!BLOCK_TOKEN_TYPES.has(token.type)) {
      const raw = token.raw ?? token.text ?? '';
      return literalParagraphToken(raw);
    }

    const next: MutableToken = { ...token };
    if (Array.isArray(token.tokens)) {
      const hasInlineChildren =
        token.type === 'paragraph' ||
        token.type === 'heading' ||
        token.type === 'text' ||
        token.type === 'taskItem';
      next.tokens = hasInlineChildren
        ? normalizeInlineTokenList(token.tokens)
        : normalizeBlockTokenList(token.tokens, inlineLex);
    }
    if (Array.isArray(token.items)) {
      next.items = normalizeBlockTokenList(token.items, inlineLex);
    }
    if (Array.isArray(token.nestedTokens)) {
      next.nestedTokens = normalizeBlockTokenList(token.nestedTokens, inlineLex);
    }
    if (token.type === 'table') {
      if (Array.isArray(token.header)) {
        next.header = token.header.map(cell => ({
          ...cell,
          tokens: Array.isArray(cell.tokens) ? normalizeInlineTokenList(cell.tokens) : cell.tokens
        }));
      }
      if (Array.isArray(token.rows)) {
        next.rows = token.rows.map(row =>
          row.map(cell => ({
            ...cell,
            tokens: Array.isArray(cell.tokens) ? normalizeInlineTokenList(cell.tokens) : cell.tokens
          }))
        );
      }
    }
    if (token.type === 'list_item' && Array.isArray(next.tokens)) {
      next.tokens = next.tokens.map((child, idx) => {
        if (child.type === 'text') {
          const inlineTokens =
            Array.isArray(child.tokens) && child.tokens.length > 0
              ? normalizeInlineTokenList(child.tokens)
              : child.text
                ? normalizeInlineTokenList(inlineLex(child.text))
                : [];
          return {
            type: 'paragraph',
            raw: child.raw,
            text: child.text ?? '',
            tokens: inlineTokens
          };
        }
        // ProseMirror `listItem` requires its first child to be a `paragraph`; keep literal `# ` prefix.
        if (idx === 0 && child.type === 'heading') {
          const prefix = `${'#'.repeat(Math.max(1, child.depth ?? 1))} `;
          const inlineTokens = Array.isArray(child.tokens)
            ? normalizeInlineTokenList(child.tokens)
            : [];
          return {
            type: 'paragraph',
            raw: child.raw,
            text: `${prefix}${child.text ?? ''}`,
            tokens: [literalTextToken(prefix), ...inlineTokens]
          };
        }
        return child;
      });
    }
    return next;
  });
}

/**
 * Create a `Marked` instance whose lexer converts `html`, `def`, and any
 * unrecognized tokens into literal text/paragraph tokens instead of dropping
 * them or passing HTML through DOMParser.
 */
function createLosslessMarked(): typeof marked {
  const instance = new Marked({ gfm: true, breaks: false });

  class LosslessLexer extends Lexer {
    private inLex = false;

    private rawInlineLex = (src: string): MutableToken[] => {
      return super.inlineTokens(src) as unknown as MutableToken[];
    };

    override lex(src: string): TokensList {
      this.inLex = true;
      let tokens: TokensList;
      try {
        tokens = super.lex(src);
      } finally {
        this.inLex = false;
      }
      const normalized = normalizeBlockTokenList(
        tokens as unknown as MutableToken[],
        this.rawInlineLex
      );
      const list = Object.assign(normalized, {
        links: tokens.links
      }) as unknown as TokensList;
      return list;
    }

    override inlineTokens(src: string, tokens: Token[] = []): Token[] {
      const res = super.inlineTokens(src, tokens);
      if (this.inLex) return res;
      return normalizeInlineTokenList(res as unknown as MutableToken[]) as unknown as Token[];
    }
  }

  // `MarkdownManager` constructs `new markedInstance.Lexer(...)` and calls `markedInstance.lexer(...)`.
  const wrapped = instance as unknown as typeof marked;
  (wrapped as unknown as { Lexer: typeof Lexer }).Lexer = LosslessLexer as unknown as typeof Lexer;
  wrapped.lexer = ((src: string) => {
    const lexer = new LosslessLexer(instance.defaults);
    return lexer.lex(src);
  }) as typeof marked.lexer;
  wrapped.getDefaults = marked.getDefaults;

  return wrapped;
}

const starterExtensions = flattenExtensions([StarterKit]);

function getStarterNode(name: string): Node {
  const found = starterExtensions.find(
    (ext): ext is Node => ext instanceof Node && ext.name === name
  );
  if (!found) throw new Error(`Missing StarterKit node extension: ${name}`);
  return found;
}

function getStarterMark(name: string): Mark {
  const found = starterExtensions.find(
    (ext): ext is Mark => ext instanceof Mark && ext.name === name
  );
  if (!found) throw new Error(`Missing StarterKit mark extension: ${name}`);
  return found;
}

const BaseCodeBlock = getStarterNode('codeBlock');
const BaseHeading = getStarterNode('heading');
const BaseLink = getStarterMark('link');
const BaseOrderedList = getStarterNode('orderedList');
const BaseParagraph = getStarterNode('paragraph');

/**
 * CodeBlock extended to:
 * 1) recognize fenced code blocks indented inside list items (`token.raw.trimStart()`),
 * 2) pick a backtick fence longer than any backtick run in its text on serialize.
 */
export const NotebookCodeBlock = BaseCodeBlock.extend({
  parseMarkdown: (token, helpers) => {
    const raw = typeof token.raw === 'string' ? token.raw.trimStart() : '';
    const codeBlockStyle = (token as { codeBlockStyle?: string }).codeBlockStyle;
    if (!raw.startsWith('```') && !raw.startsWith('~~~') && codeBlockStyle !== 'indented') {
      return [];
    }
    return helpers.createNode(
      'codeBlock',
      { language: (token as { lang?: string }).lang || null },
      token.text ? [helpers.createTextNode(token.text)] : []
    );
  },
  renderMarkdown: (node, h) => {
    const language = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
    const content = node.content ? h.renderChildren(node.content) : '';
    let maxRun = 2;
    const matches = content.match(/`+/g);
    if (matches) {
      for (const run of matches) {
        if (run.length > maxRun) maxRun = run.length;
      }
    }
    const fence = '`'.repeat(maxRun + 1);
    if (!node.content || content === '') {
      return `${fence}${language}\n\n${fence}`;
    }
    return `${fence}${language}\n${content}\n${fence}`;
  }
}).configure({
  enableTabIndentation: true
});

/**
 * OrderedList restricted to standard numeric CommonMark markers (`1.`, `1)`) by
 * disabling TipTap's custom alpha/Roman tokenizer, which treats wrapped prose
 * lines like `on)` or `so.` as nested ordered lists and swallows the word.
 */
export const NotebookOrderedList = BaseOrderedList.extend({
  markdownTokenizer: {
    name: 'orderedList',
    level: 'block',
    start: () => -1,
    tokenize: () => undefined
  }
});

const baseTableTokenizer = Table.config.markdownTokenizer;

/**
 * Table extended so `start()` only matches at a line boundary *after* index 0:
 * `marked` passes `e.slice(1)` to `startBlock` while scanning paragraph
 * interruptions, and `@tiptap/extension-table`'s default `start` checks line 0
 * and returns `0`, slicing malformed pipe+dash blocks one char at a time.
 */
const NotebookTable = Table.extend({
  markdownTokenizer: {
    name: 'table',
    level: 'block',
    start: (src: string) => {
      let offset = src.indexOf('\n');
      while (offset >= 0) {
        const lineStart = offset + 1;
        const lines = src.slice(lineStart).split('\n');
        if (
          lines.length >= 2 &&
          lines[0].includes('|') &&
          /^[ \t|:]*-[ \t|:-]*$/.test(lines[1]) &&
          lines[1].includes('|')
        ) {
          return lineStart;
        }
        offset = src.indexOf('\n', lineStart);
      }
      return -1;
    },
    tokenize: baseTableTokenizer ? baseTableTokenizer.tokenize : () => undefined
  }
}).configure({
  cellMinWidth: 100
});

/**
 * Heading extended so inline images inside a heading never produce an invalid
 * block `image` node inside `heading` (`inline*`).
 */
export const NotebookHeading = BaseHeading.extend({
  parseMarkdown: (token, helpers) => {
    const tokens = ((token.tokens ?? []) as MarkdownToken[]).map(child =>
      child.type === 'image'
        ? ({
            type: 'escape',
            raw: child.raw ?? child.text ?? '',
            text: child.raw ?? child.text ?? ''
          } as MarkdownToken)
        : child
    );
    const depth = (token as { depth?: number }).depth ?? 1;
    return helpers.createNode('heading', { level: depth }, helpers.parseInline(tokens));
  }
});

/**
 * Link extended to reject dangerous schemes (`javascript:`, `data:`, `vbscript:`)
 * during Markdown parsing as well as editor commands.
 */
export const NotebookLink = BaseLink.extend({
  parseMarkdown: (token, helpers) => {
    const href = typeof token.href === 'string' ? token.href : '';
    if (!isAllowedNotebookLinkUri(href)) {
      return helpers.createTextNode(token.raw ?? token.text ?? '');
    }
    return helpers.applyMark('link', helpers.parseInline(token.tokens || []), {
      href,
      title: token.title || null
    });
  }
}).configure({
  openOnClick: false,
  markdownLinks: true,
  protocols: ['http', 'https', 'mailto'],
  isAllowedUri: (url: string, ctx: { defaultValidate: (u: string) => boolean }) =>
    isAllowedNotebookLinkUri(url) && ctx.defaultValidate(url)
});

/** `![alt](https://… "title")`, typed. */
const TYPED_IMAGE =
  /(?:^|\s)(!\[([^\]]*)]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"([^"]*)"|'([^']*)'))?\))$/i;

/**
 * Image restricted to `http:` / `https:`, whether it comes from Markdown, pasted HTML or typing.
 * In Markdown another one falls back to literal text preserving `token.raw`.
 */
export const NotebookImage = Image.extend({
  parseHTML() {
    return [
      {
        tag: 'img[src]',
        getAttrs: element => (isAllowedNotebookImageUri(element.getAttribute('src')) ? null : false)
      }
    ];
  },
  addInputRules() {
    return [
      nodeInputRule({
        find: TYPED_IMAGE,
        type: this.type,
        getAttributes: ([, , alt, src, title, quoted]) => ({ src, alt, title: title ?? quoted })
      })
    ];
  },
  parseMarkdown: (token, helpers) => {
    const href = typeof token.href === 'string' ? token.href : '';
    if (!isAllowedNotebookImageUri(href)) {
      return helpers.createTextNode(token.raw ?? token.text ?? '');
    }
    return helpers.createNode('image', {
      src: href,
      title: token.title ?? null,
      alt: token.text ?? null
    });
  }
}).configure({
  allowBase64: false
});

type ImageTokenLike = MarkdownToken & { href?: string; title?: string | null; text?: string };
type LinkTokenLike = MarkdownToken & {
  href?: string;
  title?: string | null;
  tokens?: MarkdownToken[];
};

function isLinkedBlockImage(token: MarkdownToken): token is LinkTokenLike {
  if (token.type !== 'link') return false;
  const link = token as LinkTokenLike;
  if (!isAllowedNotebookLinkUri(link.href) || !Array.isArray(link.tokens)) return false;
  return link.tokens.some(
    child => child.type === 'image' && isAllowedNotebookImageUri((child as ImageTokenLike).href)
  );
}

/**
 * Paragraph extended so standalone disallowed images stay literal text inside a
 * paragraph, inline valid images split out cleanly as block `image` nodes, and
 * linked images (`[![alt](img)](href)`) preserve both the image and the link.
 */
export const NotebookParagraph = BaseParagraph.extend({
  parseMarkdown: (token, helpers) => {
    const tokens = (token.tokens ?? []) as MarkdownToken[];
    if (tokens.length === 1 && tokens[0].type === 'image') {
      const img = tokens[0] as ImageTokenLike;
      if (isAllowedNotebookImageUri(img.href)) {
        return helpers.parseChildren([tokens[0]]);
      }
      return helpers.createNode('paragraph', undefined, [
        helpers.createTextNode(img.raw ?? img.text ?? '')
      ]);
    }

    const hasBlockImageOrLinkedImage = tokens.some(
      t =>
        (t.type === 'image' && isAllowedNotebookImageUri((t as ImageTokenLike).href)) ||
        isLinkedBlockImage(t)
    );
    if (hasBlockImageOrLinkedImage) {
      const blocks: JSONContent[] = [];
      let inlineRun: MarkdownToken[] = [];
      const flushInline = () => {
        if (inlineRun.length === 0) return;
        const parsed = helpers.parseInline(inlineRun);
        if (parsed.length > 0) {
          blocks.push(helpers.createNode('paragraph', undefined, parsed));
        }
        inlineRun = [];
      };
      for (const child of tokens) {
        if (child.type === 'image' && isAllowedNotebookImageUri((child as ImageTokenLike).href)) {
          flushInline();
          blocks.push(...helpers.parseChildren([child]));
        } else if (isLinkedBlockImage(child)) {
          flushInline();
          const linkAttrs = {
            href: child.href ?? '',
            title: child.title || null
          };
          const remainingInline: MarkdownToken[] = [];
          for (const inner of child.tokens ?? []) {
            if (
              inner.type === 'image' &&
              isAllowedNotebookImageUri((inner as ImageTokenLike).href)
            ) {
              blocks.push(...helpers.parseChildren([inner]));
            } else {
              remainingInline.push(inner);
            }
          }
          const parsedLinkContent =
            remainingInline.length > 0 ? helpers.parseInline(remainingInline) : [];
          const linkTextNodes =
            parsedLinkContent.length > 0
              ? parsedLinkContent.map(node =>
                  node.type === 'text'
                    ? {
                        ...node,
                        marks: [...(node.marks ?? []), { type: 'link', attrs: linkAttrs }]
                      }
                    : node
                )
              : [helpers.createTextNode(linkAttrs.href, [{ type: 'link', attrs: linkAttrs }])];
          blocks.push(helpers.createNode('paragraph', undefined, linkTextNodes));
        } else {
          inlineRun.push(child);
        }
      }
      flushInline();
      return blocks;
    }

    const content = helpers.parseInline(tokens);
    if (
      tokens.length === 1 &&
      tokens[0].type === 'text' &&
      (tokens[0].raw === EMPTY_PARAGRAPH_MARKDOWN ||
        tokens[0].text === EMPTY_PARAGRAPH_MARKDOWN ||
        tokens[0].raw === NBSP_CHAR ||
        tokens[0].text === NBSP_CHAR) &&
      content.length === 1 &&
      content[0].type === 'text' &&
      (content[0].text === EMPTY_PARAGRAPH_MARKDOWN || content[0].text === NBSP_CHAR)
    ) {
      return helpers.createNode('paragraph', undefined, []);
    }
    return helpers.createNode('paragraph', undefined, content);
  }
});

/** Frozen TipTap schema extensions shared by migration, AI tools, and the WP2 editor. */
export const notebookSchemaExtensions: AnyExtension[] = [
  StarterKit.configure({
    codeBlock: false,
    heading: false,
    link: false,
    orderedList: false,
    paragraph: false,
    trailingNode: false
  }),
  NotebookParagraph,
  NotebookHeading,
  NotebookCodeBlock,
  NotebookOrderedList,
  NotebookLink,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: false }),
  NotebookTable,
  NotebookImage,
  NotebookTextColor,
  NotebookTextHighlight,
  NotebookBlockColors,
  PageBlockNode,
  PageLinkNode
];

/** Create a Markdown extension preconfigured with the lossless `Marked` instance. */
export function createNotebookMarkdownExtension(): typeof Markdown {
  return Markdown.configure({
    marked: createLosslessMarked(),
    markedOptions: { gfm: true, breaks: false }
  }) as typeof Markdown;
}

/** Create a standalone headless `MarkdownManager` wired with the frozen notebook schema. */
export function createNotebookMarkdownManager(): MarkdownManager {
  return new MarkdownManager({
    marked: createLosslessMarked(),
    markedOptions: { gfm: true, breaks: false },
    extensions: notebookSchemaExtensions
  });
}

let cachedSchema: ReturnType<typeof getSchema> | null = null;
let cachedManager: MarkdownManager | null = null;

/** Cached ProseMirror `Schema` for the v2 notebook document. */
export function getNotebookProseMirrorSchema(): ReturnType<typeof getSchema> {
  if (!cachedSchema) {
    cachedSchema = getSchema(notebookSchemaExtensions);
  }
  return cachedSchema;
}

function getMarkdownManager(): MarkdownManager {
  if (!cachedManager) {
    cachedManager = createNotebookMarkdownManager();
  }
  return cachedManager;
}

function assertAllowedJsonAttrs(
  node: Record<string, unknown>,
  schema: ReturnType<typeof getSchema>,
  inTable = false
): void {
  const nodeTypeName = typeof node.type === 'string' ? node.type : '';
  if (inTable && isPageRefNodeTypeName(nodeTypeName)) {
    throw new Error(`Node "${nodeTypeName}" is not allowed inside a table`);
  }
  const nodeType = schema.nodes[nodeTypeName];
  if (nodeType && node.attrs && typeof node.attrs === 'object' && !Array.isArray(node.attrs)) {
    const allowedAttrs = nodeType.spec.attrs ?? {};
    for (const key of Object.keys(node.attrs as Record<string, unknown>)) {
      if (!(key in allowedAttrs)) {
        throw new Error(`Attribute "${key}" is not allowed on node "${nodeTypeName}"`);
      }
    }
  }
  if (Array.isArray(node.marks)) {
    for (const rawMark of node.marks) {
      if (!rawMark || typeof rawMark !== 'object' || Array.isArray(rawMark)) continue;
      const mark = rawMark as Record<string, unknown>;
      const markTypeName = typeof mark.type === 'string' ? mark.type : '';
      const markType = schema.marks[markTypeName];
      if (markType && mark.attrs && typeof mark.attrs === 'object' && !Array.isArray(mark.attrs)) {
        const allowedAttrs = markType.spec.attrs ?? {};
        for (const key of Object.keys(mark.attrs as Record<string, unknown>)) {
          if (!(key in allowedAttrs)) {
            throw new Error(`Attribute "${key}" is not allowed on mark "${markTypeName}"`);
          }
        }
      }
    }
  }
  const nextInTable =
    inTable ||
    nodeTypeName === 'table' ||
    nodeTypeName === 'tableCell' ||
    nodeTypeName === 'tableHeader';
  if (Array.isArray(node.content)) {
    for (const child of node.content) {
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        assertAllowedJsonAttrs(child as Record<string, unknown>, schema, nextInTable);
      }
    }
  }
}

/** Validate an unknown value against the frozen ProseMirror notebook schema. */
export function validateProseMirrorDoc(
  doc: unknown
): { ok: true; doc: ProseMirrorDoc } | { ok: false; error: string } {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) {
    return { ok: false, error: 'Notebook document body must be an object' };
  }
  const candidate = doc as Record<string, unknown>;
  if (candidate.type !== 'doc' || !Array.isArray(candidate.content)) {
    return { ok: false, error: 'Notebook document body must have type "doc" and a content array' };
  }
  try {
    const schema = getNotebookProseMirrorSchema();
    schema.nodeFromJSON(candidate);
    assertAllowedJsonAttrs(candidate, schema);
    return { ok: true, doc: candidate as unknown as ProseMirrorDoc };
  } catch (err) {
    return {
      ok: false,
      error: `Notebook document body does not match schema: ${errorMessage(err)}`
    };
  }
}

/** Parse Markdown into a schema-valid v2 ProseMirror document using lossless fallbacks. */
export function parseNotebookMarkdown(markdown: string): ProseMirrorDoc {
  if (!markdown || markdown.trim() === '') {
    return createEmptyProseMirrorDoc();
  }
  const parsed = getMarkdownManager().parse(markdown);
  const content =
    Array.isArray(parsed.content) && parsed.content.length > 0
      ? (parsed.content as ProseMirrorNode[])
      : [{ type: 'paragraph' }];
  const doc: ProseMirrorDoc = { type: 'doc', content };
  // Round-trip through ProseMirror's Node.fromJSON so node shapes match editor.getJSON().
  const normalized = stripDefaultNotebookAttrs(
    getNotebookProseMirrorSchema().nodeFromJSON(doc).toJSON() as ProseMirrorDoc
  );
  if (!Array.isArray(normalized.content) || normalized.content.length === 0) {
    return createEmptyProseMirrorDoc();
  }
  return normalized;
}

/** Serialize a v2 ProseMirror document to Markdown. */
export function serializeNotebookMarkdown(doc: ProseMirrorDoc): string {
  return getMarkdownManager().serialize(doc as JSONContent);
}

/** Re-export Extension type helper for WP2 consumers extending the base schema. */
export type NotebookBaseExtension = Extension;
