import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { createLinearTool } from './createLinearTool';
import { createDragCreateTool } from './createShapeTool';
import { createDrawToShapeTool } from './drawToShape';
import { createEraserTool } from './eraser';
import { createHandTool } from './hand';
import { createPenTool } from './pen';
import { toolRegistry, type ToolRegistry } from './registry';
import { createSelectTool } from './select';
import { createTextTool } from './text';
import type { ToolDefinition } from './types';

export { createLinearTool, type LinearToolConfig } from './createLinearTool';
export { createDragCreateTool, type DragCreateToolConfig } from './createShapeTool';
export { createDrawToShapeTool, type DrawToShapeToolOptions } from './drawToShape';
export { createEraserTool, type EraserToolOptions } from './eraser';
export { createHandTool, startPanGesture } from './hand';
export { createPenTool, type PenToolOptions } from './pen';
export { createSelectTool, SELECT_HIT_TOLERANCE_PX, type SelectToolOptions } from './select';
export { createTextTool, type TextToolOptions } from './text';

/** Build the default built-in tools in canonical plan 3.5 order (`V H R D O L A P T E`), wired to `elements`. */
export function createBuiltInTools(elements: ElementRegistry = elementRegistry): ToolDefinition[] {
  return [
    createSelectTool({ elements }),
    createHandTool(),
    createDragCreateTool({
      id: 'rectangle',
      label: 'Rectangle',
      shortcuts: ['r'],
      elementType: 'rectangle',
      elements
    }),
    createDragCreateTool({
      id: 'diamond',
      label: 'Diamond',
      shortcuts: ['d'],
      elementType: 'diamond',
      elements
    }),
    createDragCreateTool({
      id: 'ellipse',
      label: 'Ellipse',
      shortcuts: ['o'],
      elementType: 'ellipse',
      elements
    }),
    createLinearTool({
      id: 'line',
      label: 'Line',
      shortcuts: ['l'],
      elementType: 'line',
      elements
    }),
    createLinearTool({
      id: 'arrow',
      label: 'Arrow',
      shortcuts: ['a'],
      elementType: 'arrow',
      elements
    }),
    createPenTool({ elements }),
    createDrawToShapeTool({ elements }),
    createTextTool({ elements }),
    createEraserTool({ elements })
  ];
}

export const selectTool: ToolDefinition = createSelectTool();
export const handTool: ToolDefinition = createHandTool();
export const rectangleTool: ToolDefinition = createDragCreateTool({
  id: 'rectangle',
  label: 'Rectangle',
  shortcuts: ['r'],
  elementType: 'rectangle'
});
export const diamondTool: ToolDefinition = createDragCreateTool({
  id: 'diamond',
  label: 'Diamond',
  shortcuts: ['d'],
  elementType: 'diamond'
});
export const ellipseTool: ToolDefinition = createDragCreateTool({
  id: 'ellipse',
  label: 'Ellipse',
  shortcuts: ['o'],
  elementType: 'ellipse'
});
export const lineTool: ToolDefinition = createLinearTool({
  id: 'line',
  label: 'Line',
  shortcuts: ['l'],
  elementType: 'line'
});
export const arrowTool: ToolDefinition = createLinearTool({
  id: 'arrow',
  label: 'Arrow',
  shortcuts: ['a'],
  elementType: 'arrow'
});
export const penTool: ToolDefinition = createPenTool();
export const drawToShapeTool: ToolDefinition = createDrawToShapeTool();
export const textTool: ToolDefinition = createTextTool();
export const eraserTool: ToolDefinition = createEraserTool();

/** Idempotently register all built-in tools on `registry`. */
export function registerBuiltInTools(
  registry: ToolRegistry = toolRegistry,
  elements: ElementRegistry = elementRegistry
): void {
  for (const tool of createBuiltInTools(elements)) {
    if (!registry.has(tool.id)) {
      registry.register(tool);
    }
  }
}
