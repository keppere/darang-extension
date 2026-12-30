import type {
  TextAlign,
  TextFont,
  TextVerticalAlign,
  WhiteboardElement
} from '@ext/whiteboard/shared/format';
import {
  DEFAULT_PASTE_OFFSET,
  createTextInputFromPlainText,
  parseClipboardText,
  remapAndOffsetElements
} from '@ext/whiteboard/renderer/core/clipboardData';
import type { EditorContext } from '@ext/whiteboard/renderer/core/editorContext';
import {
  collectBoundLabelElements,
  roundElementCoords
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ActionDefinition } from './types';

export interface PasteTextStyleDefaults {
  font?: TextFont;
  fontSize?: number;
  align?: TextAlign;
  verticalAlign?: TextVerticalAlign;
}

/** Collect selected elements together with their bound labels in scene layer order. */
export function collectSelectionWithLabels(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[]
): WhiteboardElement[] {
  const includedIds = new Set<string>(selectedIds);
  for (const label of collectBoundLabelElements(elements, includedIds)) {
    includedIds.add(label.id);
  }
  return elements.filter(el => includedIds.has(el.id));
}

/**
 * Parse untrusted clipboard text (Darang marker JSON or plain text) and commit
 * pasted elements to `ctx` in a single history entry.
 */
export function pasteClipboardText(
  ctx: EditorContext,
  rawText: string,
  textDefaults: PasteTextStyleDefaults = {},
  fallbackElements: ElementRegistry = elementRegistry
): boolean {
  if (ctx.mode !== 'edit') return false;
  const parsed = parseClipboardText(rawText);

  if (parsed.kind === 'elements') {
    if (parsed.elements.length === 0) return false;
    const remapped = remapAndOffsetElements(parsed.elements, {
      nextId: ctx.nextId,
      nextSeed: ctx.nextSeed,
      offset: DEFAULT_PASTE_OFFSET
    });
    const rounded = remapped.elements.map(el => roundElementCoords(el));
    if (ctx.getEditingGroupId() !== undefined) {
      ctx.setEditingGroupId(undefined);
    }
    const isPasted = ctx.commit(
      scene => ({
        ...scene,
        elements: [...scene.elements, ...rounded]
      }),
      'Paste'
    );
    if (!isPasted) return false;
    ctx.setSelection(remapped.primaryIds);
    return true;
  }

  if (parsed.kind === 'text') {
    const textDef = ctx.getElementDefinition?.('text') ?? fallbackElements.get('text');
    if (!textDef) return false;
    const canvasSize = ctx.getCanvasSize();
    const centerAt =
      canvasSize.width > 0 && canvasSize.height > 0
        ? ctx.screenToScene({ x: canvasSize.width / 2, y: canvasSize.height / 2 })
        : ctx.screenToScene({ x: 0, y: 0 });
    const input = createTextInputFromPlainText(parsed.text, {
      id: ctx.nextId(),
      seed: ctx.nextSeed(),
      centerAt,
      style: ctx.getCurrentStyle(),
      font: textDefaults.font,
      fontSize: textDefaults.fontSize,
      align: textDefaults.align,
      verticalAlign: textDefaults.verticalAlign,
      env: { measureText: ctx.measureText }
    });
    const element = roundElementCoords(textDef.createDefault(input));
    if (ctx.getEditingGroupId() !== undefined) {
      ctx.setEditingGroupId(undefined);
    }
    const isPasted = ctx.commit(
      scene => ({
        ...scene,
        elements: [...scene.elements, element]
      }),
      'Paste text'
    );
    if (!isPasted) return false;
    ctx.setSelection([element.id]);
    return true;
  }

  if (parsed.kind === 'error') ctx.showNotice?.(`Nothing was pasted. ${parsed.error}`);
  return false;
}

export const copyAction: ActionDefinition = {
  id: 'copy',
  label: 'Copy',
  displayShortcuts: ['Mod+C'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.getSelection().length > 0,
  run: ctx => {
    if (ctx.mode !== 'edit' || ctx.getSelection().length === 0) return;
    ctx.copySelection?.();
  }
};

export const cutAction: ActionDefinition = {
  id: 'cut',
  label: 'Cut',
  displayShortcuts: ['Mod+X'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.getSelection().length > 0,
  run: ctx => {
    if (ctx.mode !== 'edit' || ctx.getSelection().length === 0) return;
    ctx.cutSelection?.();
  }
};

export const pasteAction: ActionDefinition = {
  id: 'paste',
  label: 'Paste',
  displayShortcuts: ['Mod+V'],
  surfaces: ['contextMenu'],
  allowInViewMode: false,
  isEnabled: ctx => ctx.mode === 'edit' && ctx.paste !== undefined,
  run: ctx => {
    if (ctx.mode !== 'edit') return;
    ctx.paste?.();
  }
};
