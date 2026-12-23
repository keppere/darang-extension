import { describe, expect, it } from 'vitest';
import {
  createMockEditorContext,
  type MockEditorContext
} from '@ext/whiteboard/renderer/core/testContext';
import { ACTION_SURFACES, type ActionDefinition } from './types';

export interface ActionContractOptions {
  setupContext?: (ctx: MockEditorContext) => void;
}

/**
 * Reusable Vitest suite verifying that an `ActionDefinition` fulfils the extension contract:
 * valid metadata, valid surfaces, boolean predicates and view-mode gating.
 */
export function describeActionContract(
  action: ActionDefinition,
  options: ActionContractOptions = {}
): void {
  const makeContext = (mode: 'edit' | 'view' = 'edit'): MockEditorContext => {
    const ctx = createMockEditorContext({ mode });
    options.setupContext?.(ctx);
    return ctx;
  };

  describe(`ActionDefinition contract: ${action.id}`, () => {
    it('declares valid id, label, shortcuts and surfaces', () => {
      expect(typeof action.id).toBe('string');
      expect(action.id.length).toBeGreaterThan(0);
      expect(typeof action.label).toBe('string');
      expect(action.label.length).toBeGreaterThan(0);

      expect(action.surfaces.length).toBeGreaterThan(0);
      expect(new Set(action.surfaces).size).toBe(action.surfaces.length);
      for (const surface of action.surfaces) {
        expect((ACTION_SURFACES as readonly string[]).includes(surface)).toBe(true);
      }

      if (action.shortcuts) {
        for (const shortcut of action.shortcuts) {
          expect(typeof shortcut).toBe('string');
          expect(shortcut.length).toBeGreaterThan(0);
        }
      }
    });

    it('evaluates isEnabled and optional isChecked as booleans and respects view mode', () => {
      const editCtx = makeContext('edit');
      const enabledInEdit = action.isEnabled(editCtx);
      expect(typeof enabledInEdit).toBe('boolean');

      if (action.isChecked) {
        expect(typeof action.isChecked(editCtx)).toBe('boolean');
      }

      const viewCtx = makeContext('view');
      const enabledInView = action.isEnabled(viewCtx);
      expect(typeof enabledInView).toBe('boolean');
      if (!action.allowInViewMode) {
        expect(enabledInView).toBe(false);
      }

      if (enabledInEdit) {
        action.run(editCtx);
      }
    });
  });
}
