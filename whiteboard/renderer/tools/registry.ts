import {
  createDefinitionRegistry,
  type DefinitionRegistry
} from '@ext/whiteboard/renderer/core/registry';
import type { ToolDefinition } from './types';

export type ToolRegistry = DefinitionRegistry<ToolDefinition>;

export function createToolRegistry(): ToolRegistry {
  return createDefinitionRegistry<ToolDefinition>('tool', def => def.id);
}

export const toolRegistry: ToolRegistry = createToolRegistry();
