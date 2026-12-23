import type { BaseElement } from '@ext/whiteboard/shared/format';
import { createDefinitionRegistry } from '@ext/whiteboard/renderer/core/registry';
import type { ElementDefinition } from './types';

export interface ElementRegistry {
  register<E extends BaseElement>(definition: ElementDefinition<E>): void;
  get(type: string): ElementDefinition | undefined;
  require(type: string): ElementDefinition;
  has(type: string): boolean;
  list(): readonly ElementDefinition[];
  clear(): void;
}

/** Create an isolated element registry (useful in tests; production modules use `elementRegistry`). */
export function createElementRegistry(): ElementRegistry {
  const inner = createDefinitionRegistry<ElementDefinition>('element', def => def.type);
  return {
    register<E extends BaseElement>(definition: ElementDefinition<E>) {
      inner.register(definition);
    },
    get(type) {
      return inner.get(type);
    },
    require(type) {
      return inner.require(type);
    },
    has(type) {
      return inner.has(type);
    },
    list() {
      return inner.list();
    },
    clear() {
      inner.clear();
    }
  };
}

export const elementRegistry: ElementRegistry = createElementRegistry();
