import { DEFAULT_ELEMENT_STYLE, type RectangleElement } from '@ext/whiteboard/shared/format';
import { describeToolContract } from './contractTest';
import type { ToolDefinition } from './types';

const stubDrawTool: ToolDefinition = {
  id: 'stub-rect',
  label: 'Stub Rectangle',
  shortcuts: ['r'],
  getCursor: (_event, ctx) => (ctx.mode === 'view' ? 'default' : 'crosshair'),
  onPointerDown: (event, ctx) => {
    if (ctx.mode === 'view') return null;
    const start = event.point;
    let current = start;
    const buildPreview = (): RectangleElement => ({
      id: 'preview',
      type: 'rectangle',
      x: Math.min(start.x, current.x),
      y: Math.min(start.y, current.y),
      width: Math.abs(current.x - start.x),
      height: Math.abs(current.y - start.y),
      angle: 0,
      seed: 1,
      groupIds: [],
      style: DEFAULT_ELEMENT_STYLE
    });

    return {
      move(moveEvent) {
        current = moveEvent.point;
        ctx.setPreviewElements([buildPreview()]);
      },
      modifiersChanged() {},
      up(upEvent) {
        current = upEvent.point;
        ctx.setPreviewElements([]);
        const el = { ...buildPreview(), id: ctx.nextId(), seed: ctx.nextSeed() };
        ctx.commit(scene => ({ ...scene, elements: [...scene.elements, el] }));
      },
      cancel() {
        ctx.setPreviewElements([]);
      }
    };
  },
  onKeyDown: key => key.key === 'Escape'
};

const stubHandTool: ToolDefinition = {
  id: 'stub-hand',
  label: 'Stub Hand',
  shortcuts: ['h'],
  sticky: true,
  allowInViewMode: true,
  getCursor: () => 'grab',
  onPointerDown: (event, ctx) => {
    const startScreen = event.screenPoint;
    const startViewport = ctx.getViewport();
    return {
      move(moveEvent) {
        ctx.setViewport({
          ...startViewport,
          scrollX: startViewport.scrollX + (moveEvent.screenPoint.x - startScreen.x),
          scrollY: startViewport.scrollY + (moveEvent.screenPoint.y - startScreen.y)
        });
      },
      modifiersChanged() {},
      up() {},
      cancel() {
        ctx.setViewport(startViewport);
      }
    };
  }
};

describeToolContract(stubDrawTool, { expectGestureOnPointerDown: true });
describeToolContract(stubHandTool, { expectGestureOnPointerDown: true });
