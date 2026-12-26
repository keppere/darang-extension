import { isStoredExtensionBlock } from '@ext/notebook/renderer/extensionBlocks';
import type { AINotebookEdit } from '@ext/notebook/shared/ai';
import {
  createEmptyProseMirrorDoc,
  stripDefaultNotebookAttrs
} from '@ext/notebook/shared/notebookDocument';
import type { ProseMirrorDoc, ProseMirrorNode } from '@ext/notebook/shared/notebookTypes';
import {
  parseNotebookMarkdown,
  serializeNotebookMarkdown
} from '@ext/notebook/renderer/notebookSchema';
import { isPageRefNodeTypeName } from '@ext/notebook/renderer/pageBlockNode';

function isEmptyParagraphNode(node: ProseMirrorNode): boolean {
  if (node.type !== 'paragraph') return false;
  if (!node.content || node.content.length === 0) return true;
  return node.content.every(
    child => child.type === 'text' && (!child.text || child.text.length === 0)
  );
}

function normalizeDocContent(content: ProseMirrorNode[]): ProseMirrorDoc {
  const nonEmpty = content.length > 0 ? content : createEmptyProseMirrorDoc().content;
  return stripDefaultNotebookAttrs({ type: 'doc', content: nonEmpty });
}

function extractNodeText(node: ProseMirrorNode): string {
  if (node.type === 'text') return node.text ?? '';
  if (!node.content) return '';
  return node.content.map(extractNodeText).join('');
}

function getHeadingLevel(node: ProseMirrorNode): number {
  const level = node.attrs?.level;
  return typeof level === 'number' && Number.isFinite(level) ? level : 1;
}

function findHeadingIndex(content: ProseMirrorNode[], sectionQuery: string): number {
  const normalizedQuery = sectionQuery.trim();
  if (!normalizedQuery) {
    throw new Error('Section heading cannot be empty');
  }

  const exactMatches: number[] = [];
  const caseInsensitiveMatches: number[] = [];

  for (let i = 0; i < content.length; i += 1) {
    const node = content[i];
    if (node.type !== 'heading') continue;
    const headingText = extractNodeText(node).trim();
    if (headingText === normalizedQuery) {
      exactMatches.push(i);
    } else if (headingText.toLowerCase() === normalizedQuery.toLowerCase()) {
      caseInsensitiveMatches.push(i);
    }
  }

  const matches = exactMatches.length > 0 ? exactMatches : caseInsensitiveMatches;
  if (matches.length === 0) {
    throw new Error(`Section "${normalizedQuery}" not found in notebook`);
  }
  if (matches.length > 1) {
    throw new Error(`Multiple sections match "${normalizedQuery}"; use a more specific heading`);
  }
  return matches[0];
}

function findSectionEndIndex(content: ProseMirrorNode[], headingIdx: number): number {
  const targetLevel = getHeadingLevel(content[headingIdx]);
  for (let i = headingIdx + 1; i < content.length; i += 1) {
    if (content[i].type === 'heading' && getHeadingLevel(content[i]) <= targetLevel) {
      return i;
    }
  }
  return content.length;
}

function parseMarkdownNodes(markdown: string): ProseMirrorNode[] {
  if (markdown.trim().length === 0) return [];
  const parsed = parseNotebookMarkdown(markdown);
  if (parsed.content.length === 1 && isEmptyParagraphNode(parsed.content[0])) {
    return [];
  }
  return parsed.content;
}

function stripDuplicateSectionHeading(
  nodes: ProseMirrorNode[],
  targetHeading: ProseMirrorNode
): ProseMirrorNode[] {
  if (nodes.length === 0) return nodes;
  const first = nodes[0];
  if (first.type !== 'heading') return nodes;
  if (getHeadingLevel(first) !== getHeadingLevel(targetHeading)) return nodes;
  const firstText = extractNodeText(first).trim().toLowerCase();
  const targetText = extractNodeText(targetHeading).trim().toLowerCase();
  if (firstText === targetText) {
    return nodes.slice(1);
  }
  return nodes;
}

function nodeContainsPageRef(node: ProseMirrorNode): boolean {
  if (isPageRefNodeTypeName(node.type)) return true;
  if (!node.content) return false;
  return node.content.some(nodeContainsPageRef);
}

function replaceTextInLeafNodes(
  node: ProseMirrorNode,
  find: string,
  replace: string,
  replaceAll: boolean
): { node: ProseMirrorNode; count: number } {
  // The text of another extension's block is ids, not words.
  if (isPageRefNodeTypeName(node.type) || isStoredExtensionBlock(node)) {
    return { node, count: 0 };
  }
  if (node.type === 'text' && typeof node.text === 'string') {
    if (!node.text.includes(find)) {
      return { node, count: 0 };
    }
    if (replaceAll) {
      const parts = node.text.split(find);
      return {
        node: { ...node, text: parts.join(replace) },
        count: parts.length - 1
      };
    }
    const idx = node.text.indexOf(find);
    return {
      node: {
        ...node,
        text: `${node.text.slice(0, idx)}${replace}${node.text.slice(idx + find.length)}`
      },
      count: 1
    };
  }
  if (!node.content) {
    return { node, count: 0 };
  }

  let total = 0;
  let changed = false;
  const nextContent: ProseMirrorNode[] = [];
  for (const child of node.content) {
    if (!replaceAll && total > 0) {
      nextContent.push(child);
      continue;
    }
    const res = replaceTextInLeafNodes(child, find, replace, replaceAll);
    if (res.count > 0) changed = true;
    total += res.count;
    nextContent.push(res.node);
  }

  return changed ? { node: { ...node, content: nextContent }, count: total } : { node, count: 0 };
}

function replaceString(
  source: string,
  find: string,
  replace: string,
  replaceAll: boolean
): { result: string; count: number } {
  if (!source.includes(find)) return { result: source, count: 0 };
  if (replaceAll) {
    const parts = source.split(find);
    return { result: parts.join(replace), count: parts.length - 1 };
  }
  const idx = source.indexOf(find);
  return {
    result: `${source.slice(0, idx)}${replace}${source.slice(idx + find.length)}`,
    count: 1
  };
}

function replaceInMarkdownSlice(
  nodes: ProseMirrorNode[],
  find: string,
  replace: string,
  replaceAll: boolean
): { nodes: ProseMirrorNode[]; count: number } {
  const md = serializeNotebookMarkdown({ type: 'doc', content: nodes });
  const { result, count } = replaceString(md, find, replace, replaceAll);
  if (count === 0) return { nodes, count: 0 };
  const reparsed = parseMarkdownNodes(result);
  if (
    nodes.length === 1 &&
    reparsed.length === 1 &&
    nodes[0].type === reparsed[0].type &&
    nodes[0].attrs
  ) {
    return {
      nodes: [{ ...reparsed[0], attrs: { ...nodes[0].attrs, ...reparsed[0].attrs } }],
      count
    };
  }
  return { nodes: reparsed, count };
}

function replaceAcrossRun(
  run: ProseMirrorNode[],
  find: string,
  replace: string,
  replaceAll: boolean
): { nodes: ProseMirrorNode[]; count: number } {
  let count = 0;
  const afterSingle: ProseMirrorNode[] = [];

  for (const node of run) {
    if (!replaceAll && count > 0) {
      afterSingle.push(node);
      continue;
    }
    const res = replaceInMarkdownSlice([node], find, replace, replaceAll);
    if (res.count > 0) {
      count += res.count;
      afterSingle.push(...res.nodes);
    } else {
      afterSingle.push(node);
    }
  }

  if (!replaceAll && count > 0) {
    return { nodes: afterSingle, count };
  }

  const runMd = serializeNotebookMarkdown({ type: 'doc', content: afterSingle });
  if (!runMd.includes(find)) {
    return { nodes: afterSingle, count };
  }

  if (!replaceAll) {
    // Shrink to minimal contiguous slice containing the match so untouched blocks keep their attrs.
    let lo = 0;
    let hi = afterSingle.length;
    while (lo + 1 < hi) {
      const candidate = serializeNotebookMarkdown({
        type: 'doc',
        content: afterSingle.slice(lo + 1, hi)
      });
      if (!candidate.includes(find)) break;
      lo += 1;
    }
    while (hi - 1 > lo) {
      const candidate = serializeNotebookMarkdown({
        type: 'doc',
        content: afterSingle.slice(lo, hi - 1)
      });
      if (!candidate.includes(find)) break;
      hi -= 1;
    }
    const sliced = replaceInMarkdownSlice(afterSingle.slice(lo, hi), find, replace, false);
    if (sliced.count > 0) {
      return {
        nodes: [...afterSingle.slice(0, lo), ...sliced.nodes, ...afterSingle.slice(hi)],
        count: count + sliced.count
      };
    }
  }

  const full = replaceInMarkdownSlice(afterSingle, find, replace, replaceAll);
  return { nodes: full.nodes, count: count + full.count };
}

function applySectionEdit(
  content: ProseMirrorNode[],
  edit: Extract<AINotebookEdit, { section: string }>
): ProseMirrorNode[] {
  const headingIdx = findHeadingIndex(content, edit.section);
  const sectionEnd = findSectionEndIndex(content, headingIdx);
  const mode = edit.mode ?? 'replace';

  if (mode === 'delete') {
    return [...content.slice(0, headingIdx), ...content.slice(sectionEnd)];
  }

  const headingNode = content[headingIdx];
  const parsed = stripDuplicateSectionHeading(parseMarkdownNodes(edit.markdown ?? ''), headingNode);

  if (mode === 'replace') {
    return [...content.slice(0, headingIdx + 1), ...parsed, ...content.slice(sectionEnd)];
  }

  return [...content.slice(0, sectionEnd), ...parsed, ...content.slice(sectionEnd)];
}

function applyFindReplaceEdit(
  content: ProseMirrorNode[],
  edit: Extract<AINotebookEdit, { find: string }>
): ProseMirrorNode[] {
  const replaceAll = edit.replaceAll ?? false;
  const nextContent: ProseMirrorNode[] = [];
  let totalCount = 0;
  let currentRun: ProseMirrorNode[] = [];

  const flushRun = () => {
    if (currentRun.length === 0) return;
    if (!replaceAll && totalCount > 0) {
      nextContent.push(...currentRun);
      currentRun = [];
      return;
    }
    const res = replaceAcrossRun(currentRun, edit.find, edit.replace, replaceAll);
    totalCount += res.count;
    nextContent.push(...res.nodes);
    currentRun = [];
  };

  for (const node of content) {
    if (nodeContainsPageRef(node)) {
      flushRun();
      if (!replaceAll && totalCount > 0) {
        nextContent.push(node);
        continue;
      }
      const res = replaceTextInLeafNodes(node, edit.find, edit.replace, replaceAll);
      totalCount += res.count;
      nextContent.push(res.node);
    } else {
      currentRun.push(node);
    }
  }
  flushRun();

  if (totalCount === 0) {
    throw new Error(`Text "${edit.find}" not found in notebook`);
  }

  return nextContent;
}

/**
 * Inserts a single block node at the end of the document, or at the end of a named heading section.
 */
export function appendBlockNodeToDoc(
  doc: ProseMirrorDoc,
  blockNode: ProseMirrorNode,
  section?: string
): ProseMirrorDoc {
  const content = [...doc.content];

  if (section && section.trim().length > 0) {
    const headingIdx = findHeadingIndex(content, section);
    const insertAt = findSectionEndIndex(content, headingIdx);
    const updated = [...content.slice(0, insertAt), blockNode, ...content.slice(insertAt)];
    return normalizeDocContent(updated);
  }

  const hasOnlyEmptyParagraphs = content.every(isEmptyParagraphNode);
  const updated = hasOnlyEmptyParagraphs ? [blockNode] : [...content, blockNode];
  return normalizeDocContent(updated);
}

/**
 * Applies structured section and find/replace edits to a ProseMirror notebook document.
 * Preserves existing pageBlock/pageLink nodes and untouched block attributes.
 */
export function applyNotebookEdits(
  doc: ProseMirrorDoc,
  edits: readonly AINotebookEdit[]
): ProseMirrorDoc {
  let content = [...doc.content];

  for (const edit of edits) {
    if ('section' in edit) {
      content = applySectionEdit(content, edit);
    } else {
      content = applyFindReplaceEdit(content, edit);
    }
  }

  return normalizeDocContent(content);
}
