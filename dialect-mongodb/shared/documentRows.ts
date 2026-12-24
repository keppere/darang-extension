// ──────────────────────────────────────────────
// documentRows.ts: a document as the lines of the JSON view and the nodes of the Tree view. Only what is open becomes a
// row. An id is the way down to the value by positions, so a field name that is there twice still has two ids.
// ──────────────────────────────────────────────

import { RESERVED_KEYS, writeEjson } from './mongoEjson';
import { shellKey, shellText } from './mongoShellText';
import type { MongoPath } from './editPlan';
import type { MongoObject, MongoValue, MongoValueKind } from './mongoValue';
import { clipText, previewText, typeLabel } from './valueText';

export type DocumentTextFormat = 'shell' | 'ejson';

export type IsOpen = (id: string, depth: number) => boolean;

/** Beyond this a value is cut on screen; copying takes all of it. */
const MAX_SHOWN_TEXT = 2_000;

interface Child {
  /** Absent in an array. */
  readonly key?: string;
  readonly value: MongoValue;
}

function childrenOf(value: MongoValue): readonly Child[] {
  if (value.kind === 'object') return value.entries.map(([key, child]) => ({ key, value: child }));
  if (value.kind === 'array') return value.items.map(child => ({ value: child }));
  return [];
}

function childCountText(value: MongoValue): string {
  if (value.kind === 'array') return counted(value.items.length, 'item');
  return counted(value.kind === 'object' ? value.entries.length : 0, 'field');
}

function counted(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`;
}

// ── JSON view ──

export interface DocumentLine {
  readonly id: string;
  readonly depth: number;
  /** With its colon. */
  readonly key?: string;
  readonly text: string;
  readonly valueKind: MongoValueKind;
  /** Set on the line that opens an object or array. */
  readonly toggle?: 'open' | 'closed';
  /** What a closed object or array holds. */
  readonly note?: string;
}

export function documentLines(
  document: MongoObject,
  format: DocumentTextFormat,
  id: string,
  isOpen: IsOpen,
  maxText = MAX_SHOWN_TEXT
): DocumentLine[] {
  const lines: DocumentLine[] = [];
  const add = (value: MongoValue, key: string | undefined, at: string, depth: number, end = '') => {
    const line = { id: at, depth, key, valueKind: value.kind };
    const children = splitsIntoLines(value, format) ? childrenOf(value) : [];
    if (children.length === 0) {
      const text = format === 'shell' ? shellText(value) : writeEjson(value);
      lines.push({ ...line, text: clipText(text, maxText) + end });
      return;
    }
    const [open, close] = value.kind === 'array' ? '[]' : '{}';
    if (!isOpen(at, depth)) {
      const text = `${open} … ${close}${end}`;
      lines.push({ ...line, text, toggle: 'closed', note: childCountText(value) });
      return;
    }
    lines.push({ ...line, text: open, toggle: 'open' });
    children.forEach((child, position) => {
      const childKey = child.key === undefined ? undefined : `${keyText(child.key, format)}:`;
      const comma = position < children.length - 1 ? ',' : '';
      add(child.value, childKey, `${at}.${position}`, depth + 1, comma);
    });
    lines.push({ id: `${at}/end`, depth, text: close + end, valueKind: value.kind });
  };
  add(document, undefined, id, 0);
  return lines;
}

/** EJSON writes an object with a key such as `$oid` in an escaped form, which only makes sense whole. */
function splitsIntoLines(value: MongoValue, format: DocumentTextFormat): boolean {
  if (value.kind !== 'object' || format === 'shell') return true;
  return !value.entries.some(([key]) => RESERVED_KEYS.has(key));
}

function keyText(key: string, format: DocumentTextFormat): string {
  return format === 'shell' ? shellKey(key) : JSON.stringify(key);
}

/** The whole document as text, for the clipboard. */
export function documentText(document: MongoObject, format: DocumentTextFormat): string {
  return documentLines(document, format, '', () => true, Infinity)
    .map(line => `${'  '.repeat(line.depth)}${line.key ? `${line.key} ` : ''}${line.text}`)
    .join('\n');
}

// ── Tree view ──

export interface DocumentNode {
  readonly id: string;
  /** Down to the value by names and places; empty for the document itself. */
  readonly path: MongoPath;
  readonly parentId?: string;
  readonly depth: number;
  readonly name: string;
  readonly type: string;
  readonly text: string;
  readonly valueKind: MongoValueKind;
  /** Set on a node with children. */
  readonly toggle?: 'open' | 'closed';
}

export function documentNodes(
  document: MongoObject,
  name: string,
  id: string,
  isOpen: IsOpen
): DocumentNode[] {
  const nodes: DocumentNode[] = [];
  const add = (
    value: MongoValue,
    node: Pick<DocumentNode, 'id' | 'path' | 'parentId' | 'depth' | 'name'>
  ) => {
    const children = childrenOf(value);
    const open = children.length > 0 && isOpen(node.id, node.depth);
    const isContainer = value.kind === 'object' || value.kind === 'array';
    nodes.push({
      ...node,
      type: typeLabel(value),
      text: isContainer ? childCountText(value) : previewText(value, MAX_SHOWN_TEXT),
      valueKind: value.kind,
      ...(children.length > 0 && { toggle: open ? 'open' : 'closed' })
    });
    if (!open) return;
    children.forEach((child, position) =>
      add(child.value, {
        id: `${node.id}.${position}`,
        path: [...node.path, child.key ?? position],
        parentId: node.id,
        depth: node.depth + 1,
        name: child.key ?? String(position)
      })
    );
  };
  add(document, { id, path: [], depth: 0, name });
  return nodes;
}
