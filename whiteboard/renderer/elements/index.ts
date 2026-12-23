import type { BaseElement } from '@ext/whiteboard/shared/format';
import { arrowElement } from './arrow';
import { diamondElement } from './diamond';
import { drawElement } from './draw';
import { ellipseElement } from './ellipse';
import { lineElement } from './line';
import { rectangleElement } from './rectangle';
import { elementRegistry, type ElementRegistry } from './registry';
import { textElement } from './text';
import { triangleElement } from './triangle';
import type { ElementDefinition } from './types';

function registerIfMissing<E extends BaseElement>(
  registry: ElementRegistry,
  definition: ElementDefinition<E>
): void {
  if (!registry.has(definition.type)) {
    registry.register(definition);
  }
}

/**
 * Register all built-in whiteboard element definitions on `registry` (defaults to `elementRegistry`).
 * Idempotent per registry instance.
 */
export function registerBuiltInElements(registry: ElementRegistry = elementRegistry): void {
  registerIfMissing(registry, rectangleElement);
  registerIfMissing(registry, diamondElement);
  registerIfMissing(registry, ellipseElement);
  registerIfMissing(registry, triangleElement);
  registerIfMissing(registry, lineElement);
  registerIfMissing(registry, arrowElement);
  registerIfMissing(registry, drawElement);
  registerIfMissing(registry, textElement);
}

export { rectangleElement } from './rectangle';
export { diamondElement } from './diamond';
export { ellipseElement } from './ellipse';
export { lineElement } from './line';
export { arrowElement } from './arrow';
export { drawElement } from './draw';
export { simplifyDrawElement, simplifyStrokePoints, type SimplifiedStroke } from './draw/simplify';
export { textElement } from './text';
export { triangleElement } from './triangle';
export {
  drawElementOrPlaceholder,
  drawUnsupportedElement,
  getUnsupportedElementBounds,
  hitTestUnsupportedElement
} from './unsupported';
export { createElementRegistry, elementRegistry, type ElementRegistry } from './registry';
export * from './types';
