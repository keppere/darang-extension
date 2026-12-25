import type { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { Fragment, type Node as ProseMirrorNode, type Schema } from '@tiptap/pm/model';
import { Selection, TextSelection, type Transaction } from '@tiptap/pm/state';
import type { ProseMirrorNode as ProseMirrorJsonNode } from '@ext/notebook/shared/notebookTypes';
import { isNoteColorId, type NoteColorId } from '@ext/notebook/renderer/noteColors';
import { NOTE_COLOR_BLOCK_TYPES } from '@ext/notebook/renderer/notebookColorExtensions';
import { recordRecentNoteColor, type NoteColorKind } from '@ext/notebook/renderer/noteColorHistory';
import { EXTENSION_BLOCK_NODE, toStoredDoc } from '@ext/notebook/renderer/extensionBlocks';
import { serializeNotebookMarkdown } from '@ext/notebook/renderer/notebookSchema';

export type BlockTurnIntoKind =
  | 'paragraph'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'blockquote'
  | 'codeBlock';

export interface BlockTarget {
  node: ProseMirrorNode;
  pos: number;
}

interface BlockColorAttrs {
  blockTextColor?: NoteColorId | null;
  blockBackground?: NoteColorId | null;
}

const NON_CONVERTIBLE_BLOCK_TYPES = new Set([
  'table',
  'horizontalRule',
  'image',
  'pageBlock',
  'pageLink',
  EXTENSION_BLOCK_NODE
]);
const COLORABLE_BLOCK_TYPES = new Set<string>([...NOTE_COLOR_BLOCK_TYPES, EXTENSION_BLOCK_NODE]);

/** Resolve any document position to its enclosing top-level block node and start position. */
export function resolveTopLevelBlock(doc: ProseMirrorNode, pos: number): BlockTarget | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  if ($pos.depth === 0) {
    const nodeAfter = doc.nodeAt(pos);
    if (nodeAfter) return { node: nodeAfter, pos };
    const nodeBefore = $pos.nodeBefore;
    if (nodeBefore) return { node: nodeBefore, pos: pos - nodeBefore.nodeSize };
    return null;
  }
  const topPos = $pos.before(1);
  const topNode = doc.nodeAt(topPos);
  return topNode ? { node: topNode, pos: topPos } : null;
}

/** Resolve the top-level block at the current editor selection (falling back to the first block). */
export function resolveActiveTopLevelBlock(editor: Editor): BlockTarget | null {
  const { doc, selection } = editor.state;
  const target = resolveTopLevelBlock(doc, selection.from);
  if (target) return target;
  const first = doc.firstChild;
  return first ? { node: first, pos: 0 } : null;
}

/** Whether a block can be converted via "Turn into" without discarding grid/void structure. */
export function canTurnBlockInto(node: ProseMirrorNode | null | undefined): boolean {
  if (!node) return false;
  return !NON_CONVERTIBLE_BLOCK_TYPES.has(node.type.name);
}

/** Whether a block supports block-level text or background colour attributes. */
export function canColorBlock(node: ProseMirrorNode | null | undefined): boolean {
  if (!node) return false;
  return COLORABLE_BLOCK_TYPES.has(node.type.name);
}

/** Place a `TextSelection` immediately after an inserted block, inserting an empty paragraph if needed. */
export function setTextCaretAfterInsertedBlock(tr: Transaction, blockEndPos: number): Transaction {
  const clampedPos = Math.max(0, Math.min(blockEndPos, tr.doc.content.size));
  const near = Selection.near(tr.doc.resolve(clampedPos), 1);
  if (near instanceof TextSelection) {
    return tr.setSelection(near);
  }
  const paragraphType = tr.doc.type.schema.nodes.paragraph;
  if (!paragraphType) {
    return tr.setSelection(near);
  }
  const nextTr = tr.insert(clampedPos, paragraphType.create());
  return nextTr.setSelection(TextSelection.create(nextTr.doc, clampedPos + 1));
}

export function dispatchIsolatedBlockTransaction(editor: Editor, tr: Transaction): void {
  closeHistory(tr);
  editor.view.dispatch(tr);
  // Close history after the action too so subsequent typing within 500 ms starts a fresh undo group.
  // Keep `skipTrailingNode` so TrailingNode does not append a separate undoable paragraph step.
  editor.view.dispatch(closeHistory(editor.state.tr).setMeta('skipTrailingNode', true));
  editor.view.focus();
}

function setBlockColorAttr(
  editor: Editor,
  blockPos: number,
  attr: 'blockTextColor' | 'blockBackground',
  color: NoteColorId | null
): boolean {
  if (color !== null && !isNoteColorId(color)) return false;
  const enclosing = resolveEnclosingBlock(editor.state.doc, blockPos);
  const target = enclosing?.target ?? resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target || !canColorBlock(target.node)) return false;

  const current = isNoteColorId(target.node.attrs[attr]) ? target.node.attrs[attr] : null;
  if (current === color) return false;

  const tr = editor.state.tr
    .setNodeMarkup(target.pos, undefined, { ...target.node.attrs, [attr]: color })
    .setMeta('skipTrailingNode', true);
  dispatchIsolatedBlockTransaction(editor, tr);
  if (color !== null) {
    recordRecentNoteColor({
      kind: attr === 'blockTextColor' ? 'text' : 'background',
      color
    });
  }
  return true;
}

/** Set or clear `blockTextColor` on the block at `blockPos` in one isolated undo step. */
export function setBlockTextColor(
  editor: Editor,
  blockPos: number,
  color: NoteColorId | null
): boolean {
  return setBlockColorAttr(editor, blockPos, 'blockTextColor', color);
}

/** Set or clear `blockBackground` on the block at `blockPos` in one isolated undo step. */
export function setBlockBackground(
  editor: Editor,
  blockPos: number,
  color: NoteColorId | null
): boolean {
  return setBlockColorAttr(editor, blockPos, 'blockBackground', color);
}

/** Reset both `blockTextColor` and `blockBackground` on the block at `blockPos` in one undo step. */
export function clearBlockColors(editor: Editor, blockPos: number): boolean {
  const enclosing = resolveEnclosingBlock(editor.state.doc, blockPos);
  const target = enclosing?.target ?? resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target || !canColorBlock(target.node)) return false;

  const hasText = isNoteColorId(target.node.attrs.blockTextColor);
  const hasBg = isNoteColorId(target.node.attrs.blockBackground);
  if (!hasText && !hasBg) return false;

  const tr = editor.state.tr
    .setNodeMarkup(target.pos, undefined, {
      ...target.node.attrs,
      blockTextColor: null,
      blockBackground: null
    })
    .setMeta('skipTrailingNode', true);
  dispatchIsolatedBlockTransaction(editor, tr);
  return true;
}

/** Apply or clear an inline text colour or highlight mark over the current selection in one undo step. */
export function applyInlineNoteColor(
  editor: Editor,
  kind: NoteColorKind,
  color: NoteColorId | null
): boolean {
  if (!editor.isEditable || editor.isDestroyed) return false;
  if (color !== null && !isNoteColorId(color)) return false;
  const { state } = editor;
  if (state.selection.empty || editor.isActive('codeBlock')) return false;

  const markName = kind === 'text' ? 'textColor' : 'textHighlight';
  const markType = state.schema.marks[markName];
  if (!markType) return false;

  let tr = state.tr.setMeta('skipTrailingNode', true);
  if (color === null) {
    for (const range of state.selection.ranges) {
      tr = tr.removeMark(range.$from.pos, range.$to.pos, markType);
    }
  } else {
    const mark = markType.create({ color });
    for (const range of state.selection.ranges) {
      tr = tr.addMark(range.$from.pos, range.$to.pos, mark);
    }
  }
  if (!tr.docChanged) return false;

  dispatchIsolatedBlockTransaction(editor, tr);
  if (color !== null) {
    recordRecentNoteColor({ kind, color });
  }
  return true;
}

/** Insert an empty paragraph below `blockPos` and type `/` to open the slash menu in one undo step. */
export function insertEmptyBlockAndOpenSlashMenu(editor: Editor, blockPos: number): boolean {
  const target = resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target) return false;

  const { state } = editor;
  const paragraph = state.schema.nodes.paragraph;
  if (!paragraph) return false;

  const insertPos = target.pos + target.node.nodeSize;
  const newBlock = paragraph.create(null, [state.schema.text('/')]);
  let tr = state.tr.insert(insertPos, newBlock).setMeta('skipTrailingNode', true);
  tr = tr.setSelection(TextSelection.create(tr.doc, insertPos + 2)).scrollIntoView();
  dispatchIsolatedBlockTransaction(editor, tr);
  return true;
}

/** Delete the top-level block at `blockPos` (leaving an empty paragraph if it was the only block). */
export function deleteBlockAt(editor: Editor, blockPos: number): boolean {
  const target = resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target) return false;

  const { state } = editor;
  const { doc, schema } = state;
  let tr = state.tr.setMeta('skipTrailingNode', true);

  if (doc.childCount <= 1) {
    const paragraph = schema.nodes.paragraph?.create();
    if (!paragraph) return false;
    tr = tr.replaceWith(0, doc.content.size, paragraph);
    tr = tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView();
  } else {
    tr = tr.delete(target.pos, target.pos + target.node.nodeSize);
    const safePos = Math.min(target.pos, tr.doc.content.size);
    tr = tr.setSelection(Selection.near(tr.doc.resolve(safePos))).scrollIntoView();
  }

  dispatchIsolatedBlockTransaction(editor, tr);
  return true;
}

/** Duplicate the top-level block at `blockPos` directly below itself in one undo step. */
export function duplicateBlockAt(editor: Editor, blockPos: number): boolean {
  const target = resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target) return false;

  const copy = editor.state.schema.nodeFromJSON(target.node.toJSON());
  const insertPos = target.pos + target.node.nodeSize;
  let tr = editor.state.tr.insert(insertPos, copy).setMeta('skipTrailingNode', true);
  const selectionAnchor = copy.isAtom ? insertPos : Math.min(insertPos + 1, tr.doc.content.size);
  tr = tr.setSelection(Selection.near(tr.doc.resolve(selectionAnchor))).scrollIntoView();
  dispatchIsolatedBlockTransaction(editor, tr);
  return true;
}

type TextBlockKind = 'paragraph' | 'h1' | 'h2' | 'h3';
type ListKind = 'bulletList' | 'orderedList' | 'taskList';

const LIST_NODE_TYPES = new Set(['bulletList', 'orderedList', 'taskList']);

function extractBlockColorAttrs(node: ProseMirrorNode): BlockColorAttrs {
  const out: BlockColorAttrs = {};
  if (isNoteColorId(node.attrs.blockTextColor)) {
    out.blockTextColor = node.attrs.blockTextColor;
  }
  if (isNoteColorId(node.attrs.blockBackground)) {
    out.blockBackground = node.attrs.blockBackground;
  }
  return out;
}

function mergeBlockColorAttrs(base: BlockColorAttrs, override: BlockColorAttrs): BlockColorAttrs {
  const out: BlockColorAttrs = {};
  const text = override.blockTextColor ?? base.blockTextColor;
  const bg = override.blockBackground ?? base.blockBackground;
  if (text) out.blockTextColor = text;
  if (bg) out.blockBackground = bg;
  return out;
}

function withFallbackBlockColors(
  node: ProseMirrorNode,
  fallback: BlockColorAttrs
): ProseMirrorNode {
  if (!canColorBlock(node)) return node;
  const merged = mergeBlockColorAttrs(fallback, extractBlockColorAttrs(node));
  if (!merged.blockTextColor && !merged.blockBackground) return node;
  return node.type.create({ ...node.attrs, ...merged }, node.content, node.marks);
}

function clearNodeBlockColors(node: ProseMirrorNode): ProseMirrorNode {
  if (!canColorBlock(node)) return node;
  if (!isNoteColorId(node.attrs.blockTextColor) && !isNoteColorId(node.attrs.blockBackground)) {
    return node;
  }
  return node.type.create(
    { ...node.attrs, blockTextColor: null, blockBackground: null },
    node.content,
    node.marks
  );
}

function clearMatchingBlockColors(
  node: ProseMirrorNode,
  parentColors: BlockColorAttrs
): ProseMirrorNode {
  if (!canColorBlock(node)) return node;
  const clearText =
    parentColors.blockTextColor !== undefined &&
    node.attrs.blockTextColor === parentColors.blockTextColor;
  const clearBg =
    parentColors.blockBackground !== undefined &&
    node.attrs.blockBackground === parentColors.blockBackground;
  if (!clearText && !clearBg) return node;
  return node.type.create(
    {
      ...node.attrs,
      ...(clearText ? { blockTextColor: null } : {}),
      ...(clearBg ? { blockBackground: null } : {})
    },
    node.content,
    node.marks
  );
}

function makeTextBlock(
  schema: Schema,
  frag: Fragment,
  kind: TextBlockKind,
  colorAttrs: BlockColorAttrs = {}
): ProseMirrorNode {
  if (kind === 'paragraph') {
    return schema.nodes.paragraph.create(colorAttrs, frag);
  }
  const level = kind === 'h1' ? 1 : kind === 'h2' ? 2 : 3;
  return schema.nodes.heading.create({ level, ...colorAttrs }, frag);
}

function makeListItem(
  schema: Schema,
  targetKind: ListKind,
  children: ProseMirrorNode[],
  checked = false
): ProseMirrorNode {
  const itemType = targetKind === 'taskList' ? schema.nodes.taskItem : schema.nodes.listItem;
  const attrs = targetKind === 'taskList' ? { checked } : null;
  const normalized =
    children.length > 0 && children[0].type.name === 'paragraph'
      ? children
      : [schema.nodes.paragraph.create(), ...children];
  return itemType.create(attrs, normalized);
}

function convertListNode(
  schema: Schema,
  listNode: ProseMirrorNode,
  targetKind: ListKind,
  inheritedColors: BlockColorAttrs = {}
): ProseMirrorNode {
  const listType = schema.nodes[targetKind];
  const convertedItems: ProseMirrorNode[] = [];

  listNode.forEach(item => {
    const checked = item.type.name === 'taskItem' ? Boolean(item.attrs.checked) : false;
    const itemChildren: ProseMirrorNode[] = [];

    item.forEach((child, _offset, index) => {
      if (index === 0 && child.type.name === 'heading') {
        itemChildren.push(
          schema.nodes.paragraph.create(extractBlockColorAttrs(child), child.content)
        );
      } else if (LIST_NODE_TYPES.has(child.type.name)) {
        itemChildren.push(convertListNode(schema, child, targetKind));
      } else {
        itemChildren.push(child);
      }
    });

    convertedItems.push(makeListItem(schema, targetKind, itemChildren, checked));
  });

  return listType.create(
    mergeBlockColorAttrs(inheritedColors, extractBlockColorAttrs(listNode)),
    convertedItems
  );
}

function appendQuoteChildrenToList(
  schema: Schema,
  quoteNode: ProseMirrorNode,
  targetKind: ListKind,
  out: ProseMirrorNode[],
  pendingItems: ProseMirrorNode[],
  quoteColors: BlockColorAttrs
): void {
  const listType = schema.nodes[targetKind];
  const flushList = () => {
    if (pendingItems.length === 0) return;
    out.push(listType.create(quoteColors, pendingItems));
    pendingItems.length = 0;
  };
  const appendBlockToLastItem = (block: ProseMirrorNode) => {
    const prev = pendingItems[pendingItems.length - 1];
    pendingItems[pendingItems.length - 1] = prev.type.create(
      prev.attrs,
      prev.content.addToEnd(block)
    );
  };

  quoteNode.forEach(child => {
    const childType = child.type.name;
    if (childType === 'paragraph' || childType === 'heading') {
      pendingItems.push(
        makeListItem(schema, targetKind, [schema.nodes.paragraph.create(null, child.content)])
      );
      return;
    }
    if (LIST_NODE_TYPES.has(childType)) {
      const converted = convertListNode(schema, child, targetKind);
      if (pendingItems.length > 0) {
        appendBlockToLastItem(converted);
      } else {
        converted.forEach(item => pendingItems.push(item));
      }
      return;
    }
    if (childType === 'blockquote') {
      appendQuoteChildrenToList(
        schema,
        child,
        targetKind,
        out,
        pendingItems,
        mergeBlockColorAttrs(quoteColors, extractBlockColorAttrs(child))
      );
      return;
    }
    if (pendingItems.length > 0) {
      appendBlockToLastItem(child);
    } else {
      flushList();
      out.push(withFallbackBlockColors(child, quoteColors));
    }
  });
}

function convertToListBlocks(
  schema: Schema,
  node: ProseMirrorNode,
  targetKind: ListKind
): ProseMirrorNode[] {
  const listType = schema.nodes[targetKind];
  const typeName = node.type.name;
  const colorAttrs = extractBlockColorAttrs(node);

  if (LIST_NODE_TYPES.has(typeName)) {
    return [convertListNode(schema, node, targetKind)];
  }
  if (typeName === 'blockquote') {
    const out: ProseMirrorNode[] = [];
    const pendingItems: ProseMirrorNode[] = [];
    appendQuoteChildrenToList(schema, node, targetKind, out, pendingItems, colorAttrs);
    if (pendingItems.length > 0) {
      out.push(listType.create(colorAttrs, pendingItems));
    }
    return out.length > 0
      ? out
      : [listType.create(colorAttrs, [makeListItem(schema, targetKind, [])])];
  }
  if (typeName === 'codeBlock') {
    const lines = node.textContent.split('\n');
    const items = lines.map(line =>
      makeListItem(schema, targetKind, [
        schema.nodes.paragraph.create(null, line ? [schema.text(line)] : undefined)
      ])
    );
    return [listType.create(colorAttrs, items)];
  }
  if (typeName === 'paragraph' || typeName === 'heading') {
    return [
      listType.create(colorAttrs, [
        makeListItem(schema, targetKind, [schema.nodes.paragraph.create(null, node.content)])
      ])
    ];
  }
  return [node];
}

function unwrapToTextBlocks(
  schema: Schema,
  node: ProseMirrorNode,
  kind: TextBlockKind,
  inheritedColors: BlockColorAttrs = {}
): ProseMirrorNode[] {
  const typeName = node.type.name;
  const effectiveColors = mergeBlockColorAttrs(inheritedColors, extractBlockColorAttrs(node));

  if (typeName === 'paragraph' || typeName === 'heading') {
    return [makeTextBlock(schema, node.content, kind, effectiveColors)];
  }
  if (typeName === 'codeBlock') {
    const lines = node.textContent.split('\n');
    return lines.map(line =>
      makeTextBlock(
        schema,
        line ? Fragment.from(schema.text(line)) : Fragment.empty,
        kind,
        effectiveColors
      )
    );
  }
  if (typeName === 'blockquote') {
    const out: ProseMirrorNode[] = [];
    node.forEach(child => {
      const childType = child.type.name;
      if (childType === 'paragraph' || childType === 'heading' || childType === 'blockquote') {
        out.push(...unwrapToTextBlocks(schema, child, kind, effectiveColors));
      } else {
        out.push(withFallbackBlockColors(child, effectiveColors));
      }
    });
    return out.length > 0 ? out : [makeTextBlock(schema, Fragment.empty, kind, effectiveColors)];
  }
  if (LIST_NODE_TYPES.has(typeName)) {
    const out: ProseMirrorNode[] = [];
    node.forEach(item => {
      item.forEach(child => {
        const childType = child.type.name;
        if (
          childType === 'paragraph' ||
          childType === 'heading' ||
          LIST_NODE_TYPES.has(childType)
        ) {
          out.push(...unwrapToTextBlocks(schema, child, kind, effectiveColors));
        } else {
          out.push(withFallbackBlockColors(child, effectiveColors));
        }
      });
    });
    return out.length > 0 ? out : [makeTextBlock(schema, Fragment.empty, kind, effectiveColors)];
  }
  return [node];
}

const blocksToMarkdown = (blocks: readonly ProseMirrorNode[]): string =>
  serializeNotebookMarkdown(
    toStoredDoc({
      type: 'doc',
      content: blocks.map(block => block.toJSON() as ProseMirrorJsonNode)
    })
  );

function convertToCodeBlock(schema: Schema, node: ProseMirrorNode): ProseMirrorNode {
  if (node.type.name === 'codeBlock') {
    return node;
  }
  const markdown = blocksToMarkdown([node]).replace(/\n+$/, '');
  return schema.nodes.codeBlock.create(
    extractBlockColorAttrs(node),
    markdown ? [schema.text(markdown)] : undefined
  );
}

function buildReplacementNodes(
  schema: Schema,
  node: ProseMirrorNode,
  kind: BlockTurnIntoKind
): ProseMirrorNode[] {
  switch (kind) {
    case 'paragraph':
    case 'h1':
    case 'h2':
    case 'h3':
      return unwrapToTextBlocks(schema, node, kind);
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return convertToListBlocks(schema, node, kind);
    case 'blockquote': {
      if (node.type.name === 'blockquote') return [node];
      const colorAttrs = extractBlockColorAttrs(node);
      return [schema.nodes.blockquote.create(colorAttrs, [clearNodeBlockColors(node)])];
    }
    case 'codeBlock':
      return [convertToCodeBlock(schema, node)];
    default:
      return kind satisfies never;
  }
}

function dispatchBlockReplacement(
  editor: Editor,
  from: number,
  to: number,
  replacement: ProseMirrorNode[]
): boolean {
  if (replacement.length === 0) return false;

  let tr = editor.state.tr.replaceWith(from, to, replacement).setMeta('skipTrailingNode', true);
  const selectionAnchor = Math.min(from + 1, tr.doc.content.size);
  tr = tr.setSelection(Selection.near(tr.doc.resolve(selectionAnchor))).scrollIntoView();
  dispatchIsolatedBlockTransaction(editor, tr);
  return true;
}

/** Convert the top-level block at `blockPos` into `kind` in a single undoable transaction. */
export function turnBlockInto(editor: Editor, blockPos: number, kind: BlockTurnIntoKind): boolean {
  const target = resolveTopLevelBlock(editor.state.doc, blockPos);
  if (!target || !canTurnBlockInto(target.node)) return false;

  const replacement = buildReplacementNodes(editor.state.schema, target.node, kind);
  return dispatchBlockReplacement(
    editor,
    target.pos,
    target.pos + target.node.nodeSize,
    replacement
  );
}

interface EnclosingBlockContext {
  target: BlockTarget;
  containerDepth: number;
  containerPos: number;
}

export function resolveEnclosingBlock(
  doc: ProseMirrorNode,
  pos: number
): EnclosingBlockContext | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const $pos = doc.resolve(pos);
  // Inside a table cell/header, convert or colour the block(s) inside the cell rather than replacing the table.
  const parentName = $pos.parent.type.name;
  if ((parentName === 'tableCell' || parentName === 'tableHeader') && $pos.nodeAfter) {
    return {
      target: { node: $pos.nodeAfter, pos },
      containerDepth: $pos.depth,
      containerPos: $pos.before($pos.depth)
    };
  }
  for (let d = $pos.depth; d >= 2; d -= 1) {
    const ancestorName = $pos.node(d - 1).type.name;
    if (ancestorName === 'tableCell' || ancestorName === 'tableHeader') {
      return {
        target: { node: $pos.node(d), pos: $pos.before(d) },
        containerDepth: d - 1,
        containerPos: $pos.before(d - 1)
      };
    }
  }
  const top = resolveTopLevelBlock(doc, pos);
  return top ? { target: top, containerDepth: 0, containerPos: 0 } : null;
}

function firstBlockColorAttrs(blocks: ProseMirrorNode[]): BlockColorAttrs {
  let out: BlockColorAttrs = {};
  for (const block of blocks) {
    out = mergeBlockColorAttrs(extractBlockColorAttrs(block), out);
    if (out.blockTextColor && out.blockBackground) break;
  }
  return out;
}

function buildMultiBlockReplacement(
  schema: Schema,
  blocks: ProseMirrorNode[],
  kind: BlockTurnIntoKind
): ProseMirrorNode[] {
  if (blocks.length === 1) {
    return buildReplacementNodes(schema, blocks[0], kind);
  }
  switch (kind) {
    case 'paragraph':
    case 'h1':
    case 'h2':
    case 'h3':
      return blocks.flatMap(block => unwrapToTextBlocks(schema, block, kind));
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const merged: ProseMirrorNode[] = [];
      for (const block of blocks) {
        for (const next of convertToListBlocks(schema, block, kind)) {
          const prev = merged[merged.length - 1];
          if (prev && prev.type.name === kind && next.type.name === kind) {
            merged[merged.length - 1] = prev.type.create(
              mergeBlockColorAttrs(extractBlockColorAttrs(next), extractBlockColorAttrs(prev)),
              prev.content.append(next.content)
            );
          } else {
            merged.push(next);
          }
        }
      }
      return merged;
    }
    case 'blockquote': {
      const quoteColors = firstBlockColorAttrs(blocks);
      const inner: ProseMirrorNode[] = [];
      for (const block of blocks) {
        if (block.type.name === 'blockquote') {
          const blockColors = extractBlockColorAttrs(block);
          block.forEach(child =>
            inner.push(
              clearMatchingBlockColors(withFallbackBlockColors(child, blockColors), quoteColors)
            )
          );
        } else {
          inner.push(clearMatchingBlockColors(block, quoteColors));
        }
      }
      return inner.length > 0 ? [schema.nodes.blockquote.create(quoteColors, inner)] : [];
    }
    case 'codeBlock': {
      const markdown = blocksToMarkdown(blocks).replace(/\n+$/, '');
      return [
        schema.nodes.codeBlock.create(
          firstBlockColorAttrs(blocks),
          markdown ? [schema.text(markdown)] : undefined
        )
      ];
    }
    default:
      return kind satisfies never;
  }
}

function resolveSelectionEndPos(doc: ProseMirrorNode, from: number, to: number): number {
  if (to <= from) return to;
  const $to = doc.resolve(to);
  if ($to.parent.isTextblock && $to.parentOffset === 0) {
    let boundaryDepth = $to.depth;
    while (boundaryDepth > 1 && $to.index(boundaryDepth - 1) === 0) {
      boundaryDepth -= 1;
    }
    if (boundaryDepth >= 1) {
      const boundaryPos = $to.before(boundaryDepth);
      return Math.max(from, boundaryPos - 1);
    }
  }
  return to - 1;
}

/**
 * Convert the block(s) covered by the current selection into `kind` in one undoable step,
 * preserving text, links, and nested structure across lists, blockquotes, and table cells.
 */
export function turnSelectionInto(editor: Editor, kind: BlockTurnIntoKind): boolean {
  const { doc, selection, schema } = editor.state;
  const { from, to } = selection;
  const effectiveTo = resolveSelectionEndPos(doc, from, to);
  const fromCtx = resolveEnclosingBlock(doc, from);
  const toCtx = resolveEnclosingBlock(doc, effectiveTo);
  if (!fromCtx || !toCtx) return false;
  if (
    fromCtx.containerDepth !== toCtx.containerDepth ||
    fromCtx.containerPos !== toCtx.containerPos
  ) {
    return false;
  }

  const rangeStart = fromCtx.target.pos;
  const rangeEnd = toCtx.target.pos + toCtx.target.node.nodeSize;
  const containerNode =
    fromCtx.containerDepth === 0
      ? doc
      : doc.resolve(fromCtx.target.pos).node(fromCtx.containerDepth);
  const containerContentStart = fromCtx.containerDepth === 0 ? 0 : fromCtx.containerPos + 1;

  const blocks: ProseMirrorNode[] = [];
  containerNode.forEach((child, offset) => {
    const childStart = containerContentStart + offset;
    const childEnd = childStart + child.nodeSize;
    if (childEnd > rangeStart && childStart < rangeEnd) {
      blocks.push(child);
    }
  });

  if (blocks.length === 0 || !blocks.every(canTurnBlockInto)) return false;
  const replacement = buildMultiBlockReplacement(schema, blocks, kind);
  return dispatchBlockReplacement(editor, rangeStart, rangeEnd, replacement);
}
