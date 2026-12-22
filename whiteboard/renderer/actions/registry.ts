import {
  createDefinitionRegistry,
  type DefinitionRegistry
} from '@ext/whiteboard/renderer/core/registry';
import type { ActionDefinition } from './types';

export type ActionRegistry = DefinitionRegistry<ActionDefinition>;

export function createActionRegistry(): ActionRegistry {
  return createDefinitionRegistry<ActionDefinition>('action', def => def.id);
}

export const actionRegistry: ActionRegistry = createActionRegistry();
