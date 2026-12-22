import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type RectangleElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { parseRectangleElement } from '@ext/whiteboard/shared/parse';
import { serializeClipboardSelection } from '@ext/whiteboard/renderer/core/clipboardData';
import { createMockEditorContext } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { textElement } from '@ext/whiteboard/renderer/elements/text';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { describeActionContract } from './contractTest';
import {
  bringForwardAction,
  bringToFrontAction,
  createBuiltInActions,
  createZoomFitAction,
  createZoomSelectionAction,
  deleteAction,
  duplicateAction,
  groupAction,
  nudgeActions,
  pasteClipboardText,
  redoAction,
  registerBuiltInActions,
  selectAllAction,
  sendBackwardAction,
  sendToBackAction,
  toolLockAction,
  undoAction,
  ungroupAction,
  zoomResetAction
} from './index';
import { createActionRegistry } from './registry';

const fakeRectDef: ElementDefinition<RectangleElement> = {
  type: 'rectangle',
  capabilities: { styles: ['stroke'], bindable: true, labelable: true, handles: 'box' },
  createDefault: input => ({
    id: input.id,
    type: 'rectangle',
    x: input.x,
    y: input.y,
    width: input.width ?? 100,
    height: input.height ?? 60,
    angle: 0,
    seed: 1,
    groupIds: [],
    style: DEFAULT_ELEMENT_STYLE
  }),
  parse: parseRectangleElement,
  bounds: el => ({ x: el.x, y: el.y, width: el.width, height: el.height }),
  hitTest: () => false,
  resize: el => el,
  draw: () => []
};

const fakeElements = createElementRegistry();
fakeElements.register(fakeRectDef);

for (const action of createBuiltInActions(fakeElements)) {
  describeActionContract(action, {
    setupContext: ctx => {
      const el = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 10, width: 80, height: 40 });
      ctx.commit(s => ({ ...s, elements: [el] }));
      ctx.setSelection(['r1']);
    }
  });
}

describe('built-in whiteboard actions', () => {
  it('registers all built-in actions idempotently', () => {
    const registry = createActionRegistry();
    registerBuiltInActions(registry);
    registerBuiltInActions(registry);

    expect(registry.has('undo')).toBe(true);
    expect(registry.has('redo')).toBe(true);
    expect(registry.has('delete')).toBe(true);
    expect(registry.has('select-all')).toBe(true);
    expect(registry.has('tool-lock')).toBe(true);
    expect(registry.has('zoom-reset')).toBe(true);
    expect(registry.has('zoom-fit')).toBe(true);
    expect(registry.has('zoom-selection')).toBe(true);
    expect(registry.has('copy')).toBe(true);
    expect(registry.has('cut')).toBe(true);
    expect(registry.has('paste')).toBe(true);
    expect(registry.has('duplicate')).toBe(true);
    expect(registry.has('group')).toBe(true);
    expect(registry.has('ungroup')).toBe(true);
    expect(registry.has('bring-to-front')).toBe(true);
    expect(registry.has('bring-forward')).toBe(true);
    expect(registry.has('send-backward')).toBe(true);
    expect(registry.has('send-to-back')).toBe(true);
    expect(registry.has('nudge-left')).toBe(true);
    expect(registry.has('nudge-down-large')).toBe(true);
  });

  it('runs undo, redo, delete, selectAll, nudge and toolLock correctly', () => {
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 20, y: 30, width: 50, height: 50 });
    const r2 = fakeRectDef.createDefault({ id: 'r2', x: 200, y: 150, width: 60, height: 40 });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, r2]
      }
    });

    selectAllAction.run(ctx);
    expect(ctx.getSelection()).toEqual(['r1', 'r2']);

    // Nudge right 1px and down 10px
    const nudgeRight = nudgeActions.find(a => a.id === 'nudge-right')!;
    const nudgeDownLarge = nudgeActions.find(a => a.id === 'nudge-down-large')!;
    nudgeRight.run(ctx);
    nudgeDownLarge.run(ctx);
    expect(ctx.getElement('r1')).toMatchObject({ x: 21, y: 40 });

    // Undo and redo
    expect(undoAction.isEnabled(ctx)).toBe(true);
    undoAction.run(ctx);
    expect(ctx.getElement('r1')).toMatchObject({ x: 21, y: 30 });
    expect(redoAction.isEnabled(ctx)).toBe(true);
    redoAction.run(ctx);
    expect(ctx.getElement('r1')).toMatchObject({ x: 21, y: 40 });

    // Delete
    ctx.setSelection(['r1']);
    deleteAction.run(ctx);
    expect(ctx.getElements().map(e => e.id)).toEqual(['r2']);
    expect(ctx.getSelection()).toEqual([]);

    // Tool lock toggle
    expect(toolLockAction.isChecked?.(ctx)).toBe(false);
    toolLockAction.run(ctx);
    expect(toolLockAction.isChecked?.(ctx)).toBe(true);
  });

  it('runs zoom-reset, zoom-fit and zoom-selection and blocks when allowNavigation is false', () => {
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 100, y: 100, width: 100, height: 50 });
    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1]
      },
      selection: ['r1'],
      viewport: { scrollX: 0, scrollY: 0, zoom: 2 },
      canvasSize: { width: 800, height: 600 }
    });

    const zoomFit = createZoomFitAction(fakeElements);
    const zoomSel = createZoomSelectionAction(fakeElements);

    zoomResetAction.run(ctx);
    expect(ctx.getViewport().zoom).toBe(1);

    zoomSel.run(ctx);
    expect(ctx.getViewport().zoom).toBe(4);

    zoomFit.run(ctx);
    expect(ctx.getViewport().zoom).toBe(1);

    const locked = createMockEditorContext({ allowNavigation: false, selection: ['r1'] });
    expect(zoomResetAction.isEnabled(locked)).toBe(false);
    expect(zoomFit.isEnabled(locked)).toBe(false);
    expect(zoomSel.isEnabled(locked)).toBe(false);
  });

  it('selectAllAction excludes bound label elements', () => {
    const rect = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 10 });
    const label = {
      id: 'lbl-1',
      type: 'text' as const,
      x: 20,
      y: 20,
      width: 40,
      height: 20,
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE,
      text: 'Label',
      font: 'normal' as const,
      fontSize: 16,
      align: 'center' as const,
      verticalAlign: 'middle' as const,
      containerId: 'r1'
    };
    const standaloneText = { ...label, id: 'txt-1', containerId: undefined };

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [rect, label, standaloneText]
      }
    });

    selectAllAction.run(ctx);
    expect(ctx.getSelection()).toEqual(['r1', 'txt-1']);
  });

  it('duplicates selection with bound labels, remapping ids and preserving internal bindings', () => {
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 20, width: 80, height: 40 });
    const r2 = fakeRectDef.createDefault({ id: 'r2', x: 200, y: 20, width: 80, height: 40 });
    const l1: TextElement = {
      ...textElement.createDefault({ id: 'l1', x: 20, y: 30, text: 'Box', containerId: 'r1' }),
      width: 60,
      height: 20
    };
    const arrow: ArrowElement = {
      id: 'a1',
      type: 'arrow',
      x: 90,
      y: 40,
      width: 110,
      height: 0,
      angle: 0,
      seed: 5,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE,
      points: [
        [0, 0],
        [110, 0]
      ],
      startBinding: { elementId: 'r1', anchor: [1, 0.5], mode: 'orbit' },
      endBinding: { elementId: 'r2', anchor: [0, 0.5], mode: 'orbit' },
      startHead: 'none',
      endHead: 'arrow'
    };

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, l1, r2, arrow]
      },
      selection: ['r1', 'a1']
    });

    duplicateAction.run(ctx);
    expect(ctx.getCommitCount()).toBe(1);
    const elements = ctx.getElements();
    expect(elements).toHaveLength(7);

    const dupRect = elements[4];
    const dupLabel = elements[5] as TextElement;
    const dupArrow = elements[6] as ArrowElement;
    expect(dupRect.id).not.toBe('r1');
    expect(dupRect.x).toBe(30);
    expect(dupRect.y).toBe(40);
    expect(dupLabel.containerId).toBe(dupRect.id);
    expect(dupArrow.startBinding?.elementId).toBe(dupRect.id);
    expect(dupArrow.endBinding).toBeUndefined();
    expect(ctx.getSelection()).toEqual([dupRect.id, dupArrow.id]);
  });

  it('groups, ungroups, and reorders layer order keeping labels and groups together', () => {
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 0, y: 0 });
    const l1: TextElement = {
      ...textElement.createDefault({ id: 'l1', x: 10, y: 10, text: 'L1', containerId: 'r1' }),
      width: 40,
      height: 20
    };
    const r2 = fakeRectDef.createDefault({ id: 'r2', x: 120, y: 0 });
    const r3 = fakeRectDef.createDefault({ id: 'r3', x: 240, y: 0 });

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, l1, r2, r3]
      },
      selection: ['r1']
    });

    // Cannot group a single element
    expect(groupAction.isEnabled(ctx)).toBe(false);
    expect(ungroupAction.isEnabled(ctx)).toBe(false);

    // Group r1 + r2
    ctx.setSelection(['r1', 'r2']);
    expect(groupAction.isEnabled(ctx)).toBe(true);
    groupAction.run(ctx);
    const gid = ctx.getElement('r1')?.groupIds?.[0];
    expect(gid).toBeTruthy();
    expect(ctx.getElement('r2')!.groupIds).toEqual([gid]);
    expect(ctx.getElement('l1')!.groupIds).toEqual([]);
    expect(ungroupAction.isEnabled(ctx)).toBe(true);

    // Bring grouped r1+r2 forward past r3 (keeps l1 directly above r1)
    expect(bringForwardAction.isEnabled(ctx)).toBe(true);
    expect(bringToFrontAction.isEnabled(ctx)).toBe(true);
    expect(sendBackwardAction.isEnabled(ctx)).toBe(false);
    bringToFrontAction.run(ctx);
    expect(ctx.getElements().map(e => e.id)).toEqual(['r3', 'r1', 'l1', 'r2']);

    expect(sendToBackAction.isEnabled(ctx)).toBe(true);
    sendBackwardAction.run(ctx);
    expect(ctx.getElements().map(e => e.id)).toEqual(['r1', 'l1', 'r2', 'r3']);

    // Ungroup dissolves gid
    ungroupAction.run(ctx);
    expect(ctx.getElement('r1')!.groupIds).toEqual([]);
    expect(ctx.getElement('r2')!.groupIds).toEqual([]);
  });

  it('pastes Darang JSON clipboard markers and plain text centered in the viewport', () => {
    const r1 = fakeRectDef.createDefault({ id: 'r1', x: 10, y: 20, width: 60, height: 40 });
    const l1: TextElement = {
      ...textElement.createDefault({ id: 'l1', x: 15, y: 25, text: 'Note', containerId: 'r1' }),
      width: 50,
      height: 20
    };
    const elementsReg = createElementRegistry();
    elementsReg.register(fakeRectDef);
    elementsReg.register(textElement);

    const ctx = createMockEditorContext({
      scene: {
        type: WHITEBOARD_SCENE_TYPE,
        version: WHITEBOARD_FORMAT_VERSION,
        elements: [r1, l1]
      },
      viewport: { scrollX: 0, scrollY: 0, zoom: 1 },
      canvasSize: { width: 800, height: 600 }
    });

    const marker = serializeClipboardSelection([r1, l1], ['r1']);
    expect(pasteClipboardText(ctx, marker, {}, elementsReg)).toBe(true);
    expect(ctx.getElements()).toHaveLength(4);
    const pastedRect = ctx.getElements()[2];
    const pastedLabel = ctx.getElements()[3] as TextElement;
    expect(pastedRect.id).not.toBe('r1');
    expect(pastedLabel.containerId).toBe(pastedRect.id);

    // Plain text becomes a new standalone text element centered at viewport center (400, 300)
    expect(
      pasteClipboardText(ctx, 'Hello clipboard', { font: 'hand', fontSize: 20 }, elementsReg)
    ).toBe(true);
    expect(ctx.getElements()).toHaveLength(5);
    const pastedText = ctx.getElements()[4] as TextElement;
    expect(pastedText.type).toBe('text');
    expect(pastedText.text).toBe('Hello clipboard');
    expect(pastedText.font).toBe('hand');
    expect(pastedText.x + pastedText.width / 2).toBeCloseTo(400, 0);
    expect(pastedText.y + pastedText.height / 2).toBeCloseTo(300, 0);

    // Empty / invalid marker clipboard payload is ignored
    expect(pasteClipboardText(ctx, '', {}, elementsReg)).toBe(false);
    expect(
      pasteClipboardText(
        ctx,
        JSON.stringify({ type: 'darang-whiteboard/clipboard', version: 99, elements: [r1] }),
        {},
        elementsReg
      )
    ).toBe(false);
    expect(ctx.getElements()).toHaveLength(5);
  });
});
