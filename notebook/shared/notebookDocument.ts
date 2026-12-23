import type {
  NotebookDocumentV2,
  ProseMirrorDoc,
  ProseMirrorMark,
  ProseMirrorNode
} from './notebookTypes';

function isDefaultNullBlockAttr(key: string, value: unknown): boolean {
  return (key === 'blockTextColor' || key === 'blockBackground') && value === null;
}

function canonicalizeAttrs(
  attrs: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!attrs) return undefined;
  const entries = Object.entries(attrs)
    .filter(([key, value]) => value !== undefined && !isDefaultNullBlockAttr(key, value))
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries);
}

function stripNodeDefaultAttrs(node: ProseMirrorNode): ProseMirrorNode {
  let nextAttrs = node.attrs;
  if (node.attrs) {
    const entries = Object.entries(node.attrs).filter(
      ([key, value]) => value !== undefined && !isDefaultNullBlockAttr(key, value)
    );
    nextAttrs = entries.length > 0 ? Object.fromEntries(entries) : undefined;
  }

  const out: ProseMirrorNode = { type: node.type };
  if (nextAttrs) out.attrs = nextAttrs;
  if (typeof node.text === 'string') out.text = node.text;
  if (node.marks) out.marks = node.marks;
  if (node.content) out.content = node.content.map(stripNodeDefaultAttrs);
  return out;
}

/**
 * Remove default `null` block colour attributes (`blockTextColor`, `blockBackground`)
 * from a ProseMirror document so uncoloured documents produce minimal byte-identical JSON.
 */
export function stripDefaultNotebookAttrs(doc: ProseMirrorDoc): ProseMirrorDoc {
  return {
    type: 'doc',
    content: doc.content.map(stripNodeDefaultAttrs)
  };
}

function canonicalizeMarks(marks: ProseMirrorMark[] | undefined): ProseMirrorMark[] | undefined {
  if (!marks || marks.length === 0) return undefined;
  return marks
    .map(mark => {
      const attrs = canonicalizeAttrs(mark.attrs);
      return attrs ? { type: mark.type, attrs } : { type: mark.type };
    })
    .sort((a, b) => {
      const typeCmp = a.type.localeCompare(b.type);
      if (typeCmp !== 0) return typeCmp;
      return JSON.stringify(a.attrs ?? {}).localeCompare(JSON.stringify(b.attrs ?? {}));
    });
}

function canonicalizeNode(node: ProseMirrorNode): ProseMirrorNode {
  const out: ProseMirrorNode = { type: node.type };
  const rawAttrs =
    (node.type === 'pageBlock' || node.type === 'pageLink') && node.attrs?.title === undefined
      ? { ...node.attrs, title: 'Untitled' }
      : node.attrs;
  const attrs = canonicalizeAttrs(rawAttrs);
  if (attrs) out.attrs = attrs;
  if (typeof node.text === 'string') out.text = node.text;
  const marks = canonicalizeMarks(node.marks);
  if (marks) out.marks = marks;
  if (Array.isArray(node.content) && node.content.length > 0) {
    out.content = node.content.map(canonicalizeNode);
  }
  return out;
}

/** Empty v2 ProseMirror document matching TipTap's initial empty editor state. */
export function createEmptyProseMirrorDoc(): ProseMirrorDoc {
  return {
    type: 'doc',
    content: [{ type: 'paragraph' }]
  };
}

/**
 * Deterministic hash of notebook identity (`version`, `title`, `doc`) that
 * ignores `createdAt` / `updatedAt` and normalizes empty `attrs`/`marks`/`content`.
 */
export function canonicalNotebookHash(input: {
  version: 2;
  title: string;
  doc: ProseMirrorDoc;
}): string {
  const canonicalDoc = canonicalizeNode(input.doc);
  return JSON.stringify({
    version: 2,
    title: input.title,
    doc: canonicalDoc
  });
}

/** Create a clean empty v2 notebook document. */
export function createEmptyNotebookV2(
  title = 'Untitled Notebook',
  now: string = new Date().toISOString()
): NotebookDocumentV2 {
  return {
    version: 2,
    title: title.trim() ? title : 'Untitled Notebook',
    doc: createEmptyProseMirrorDoc(),
    createdAt: now,
    updatedAt: now
  };
}

/** Serialize a v2 notebook document for local file or cloud storage. */
export function serializeNotebookV2(doc: NotebookDocumentV2): string {
  return JSON.stringify(doc);
}
