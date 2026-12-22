import type { EditorMode } from '@ext/whiteboard/renderer/core/editorContext';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import { registerBuiltInTools } from '@ext/whiteboard/renderer/tools/index';
import { createToolRegistry } from '@ext/whiteboard/renderer/tools/registry';
import type { BaseElement } from '@ext/whiteboard/shared/format';
import { createWhiteboardEditorContext } from './createEditorContext';
import { createInteractionStore } from './interactionStore';

export function createSessionStub<E extends BaseElement>(options: {
  elements?: ElementDefinition<E>[];
  mode?: EditorMode;
  allowNavigation?: boolean;
}) {
  const registry = createElementRegistry();
  for (const def of options.elements ?? []) {
    registry.register(def);
  }
  const session = createWhiteboardSession({ elements: registry });
  const tools = createToolRegistry();
  registerBuiltInTools(tools, registry);
  const interactionStore = createInteractionStore();
  const ctx = createWhiteboardEditorContext({
    session,
    interactionStore,
    tools,
    measureEnv: createMockMeasureEnv(),
    mode: options.mode ?? 'edit',
    allowNavigation: options.allowNavigation ?? true
  });
  return { session, registry, tools, interactionStore, ctx };
}
