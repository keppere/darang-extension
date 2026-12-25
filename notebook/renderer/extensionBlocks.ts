import { isRecord } from '@shared/utils/guards';
import type { ProseMirrorDoc, ProseMirrorNode } from '@ext/notebook/shared/notebookTypes';

/**
 * Blocks of other extensions. A notebook stores one as a code block whose language names it and whose text is its config:
 * every version of the app opens, shows and saves that without a change, and it survives Markdown. Only the editor has a
 * node of its own for it.
 */
const LANGUAGE_PREFIX = 'darang-block:';

export const EXTENSION_BLOCK_NODE = 'extensionBlock';

export type ExtensionBlockConfig = Readonly<Record<string, unknown>>;

/** The config in a block's text, or nothing if the text is not one: it stays a code block then. */
export function parseBlockConfig(text: string): ExtensionBlockConfig | undefined {
  try {
    const config: unknown = JSON.parse(text);
    return isRecord(config) ? config : undefined;
  } catch {
    return undefined;
  }
}

/** The block a code block's language names. */
export function blockKindOf(language: unknown): string | undefined {
  if (typeof language !== 'string' || !language.startsWith(LANGUAGE_PREFIX)) return undefined;
  const kind = language.slice(LANGUAGE_PREFIX.length);
  // A class name in HTML would end at a space.
  return /^\S+$/.test(kind) ? kind : undefined;
}

export const blockLanguage = (kind: string): string => `${LANGUAGE_PREFIX}${kind}`;

export const isStoredExtensionBlock = (node: ProseMirrorNode): boolean =>
  node.type === 'codeBlock' && blockKindOf(node.attrs?.language) !== undefined;

function toEditorNode(node: ProseMirrorNode): ProseMirrorNode {
  if (!isStoredExtensionBlock(node)) return node;
  const { language, ...attrs } = node.attrs ?? {};
  const text = (node.content ?? []).map(child => child.text ?? '').join('');
  if (!parseBlockConfig(text)) return node;
  return { type: EXTENSION_BLOCK_NODE, attrs: { ...attrs, kind: blockKindOf(language), text } };
}

function toStoredNode(node: ProseMirrorNode): ProseMirrorNode {
  if (node.type !== EXTENSION_BLOCK_NODE) return node;
  const { kind, text, ...attrs } = node.attrs ?? {};
  return {
    type: 'codeBlock',
    attrs: { ...attrs, language: blockLanguage(String(kind)) },
    // An empty text node is not valid, and a document with one does not open.
    content: [{ type: 'text', text: typeof text === 'string' && text !== '' ? text : '{}' }]
  };
}

/** A tree without a match keeps its identity. */
function mapNodes<T extends ProseMirrorNode>(
  node: T,
  change: (node: ProseMirrorNode) => ProseMirrorNode
): T {
  if (!node.content) return node;
  const content = node.content.map(child => mapNodes(change(child), change));
  return content.some((child, index) => child !== node.content?.[index])
    ? { ...node, content }
    : node;
}

/** A saved document as the editor holds it. */
export const toEditorDoc = (doc: ProseMirrorDoc): ProseMirrorDoc => mapNodes(doc, toEditorNode);

/** The editor's document as it is saved. */
export const toStoredDoc = (doc: ProseMirrorDoc): ProseMirrorDoc => mapNodes(doc, toStoredNode);
