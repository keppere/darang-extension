import type {
  ArrowElement,
  ElementStyle,
  TextElement,
  WhiteboardElement,
  WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import { roundCoord } from '@ext/whiteboard/renderer/core/geometry';
import {
  collectBoundLabelElements,
  isBaseElement,
  isBoundLabelElement,
  replaceElementsInScene
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import {
  STYLE_KEYS,
  type ElementDefinition,
  type StyleKey
} from '@ext/whiteboard/renderer/elements/types';
import type { ExtraStyleDefaults, StoredStyleDefaults } from './styleDefaults';

export interface StyleChangePatch {
  key: StyleKey;
  value: ElementStyle[keyof ElementStyle] | ExtraStyleDefaults[keyof ExtraStyleDefaults];
}

const ELEMENT_STYLE_KEY_SET: ReadonlySet<StyleKey> = new Set<StyleKey>([
  'stroke',
  'fill',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'corners'
]);

const TOOL_ELEMENT_FALLBACK: Readonly<Record<string, string>> = {
  pen: 'draw',
  freedraw: 'draw',
  // The recognised shape is unknown until release; a closed shape offers every style it could use.
  'draw-to-shape': 'rectangle'
};

export function isElementStyleKey(key: StyleKey): key is keyof ElementStyle {
  return ELEMENT_STYLE_KEY_SET.has(key);
}

/** Resolve elements whose style capabilities apply (active/pending text edit, or selection + bound labels). */
export function resolveStyleTargets(
  elements: readonly WhiteboardElement[],
  selection: readonly string[],
  editingTextId: string | undefined,
  previewElements: readonly WhiteboardElement[] = []
): WhiteboardElement[] {
  if (editingTextId !== undefined) {
    const editing =
      elements.find(el => el.id === editingTextId) ??
      previewElements.find(el => el.id === editingTextId);
    return editing ? [editing] : [];
  }
  if (selection.length === 0) return [];
  const selectedSet = new Set(selection);
  const includedIds = new Set(selection);
  for (const label of collectBoundLabelElements(elements, selectedSet)) {
    includedIds.add(label.id);
  }
  return elements.filter(el => includedIds.has(el.id));
}

/** Resolve the element definition associated with `activeToolId` when selection is empty. */
export function resolveToolElementDefinition(
  activeToolId: string,
  getElementDefinition: (type: string) => ElementDefinition | undefined
): ElementDefinition | undefined {
  const direct = getElementDefinition(activeToolId);
  if (direct) return direct;
  const mapped = TOOL_ELEMENT_FALLBACK[activeToolId];
  return mapped ? getElementDefinition(mapped) : undefined;
}

/** Collect the ordered union of supported `StyleKey`s from capabilities only (never switching on type). */
export function collectSupportedStyleKeys(
  targets: readonly WhiteboardElement[],
  activeToolId: string,
  getElementDefinition: (type: string) => ElementDefinition | undefined
): StyleKey[] {
  const keySet = new Set<StyleKey>();

  if (targets.length > 0) {
    for (const el of targets) {
      const def = getElementDefinition(el.type);
      if (!def) continue;
      for (const key of def.capabilities.styles) {
        keySet.add(key);
      }
    }
  } else {
    const toolDef = resolveToolElementDefinition(activeToolId, getElementDefinition);
    if (toolDef) {
      for (const key of toolDef.capabilities.styles) {
        keySet.add(key);
      }
    }
  }

  return STYLE_KEYS.filter(key => keySet.has(key));
}

function readElementStyleKeyValue(
  el: WhiteboardElement,
  key: StyleKey
): string | number | undefined {
  if (isElementStyleKey(key)) {
    return isBaseElement(el) ? el.style[key] : undefined;
  }
  const record = el as unknown as Record<string, unknown>;
  const val = record[key];
  if (val === undefined && key === 'pathType') {
    return 'sharp';
  }
  return typeof val === 'string' || typeof val === 'number' ? val : undefined;
}

/** Read the current display value for `key` across `targets` (returns `undefined` when mixed). */
export function readStyleDisplayValue(
  targets: readonly WhiteboardElement[],
  key: StyleKey,
  defaults: StoredStyleDefaults,
  getElementDefinition: (type: string) => ElementDefinition | undefined
): string | number | undefined {
  const defaultValue = isElementStyleKey(key)
    ? defaults.style[key]
    : defaults.extra[key as keyof ExtraStyleDefaults];

  if (targets.length === 0) {
    return defaultValue;
  }

  let foundFirst = false;
  let commonValue: string | number | undefined;

  for (const el of targets) {
    const def = getElementDefinition(el.type);
    if (!def || !def.capabilities.styles.includes(key)) continue;
    const val = readElementStyleKeyValue(el, key);
    if (val === undefined) continue;
    if (!foundFirst) {
      foundFirst = true;
      commonValue = val;
    } else if (commonValue !== val) {
      return undefined;
    }
  }

  return foundFirst ? commonValue : defaultValue;
}

function isStandaloneTextElement(el: WhiteboardElement): el is TextElement {
  return (
    el.type === 'text' &&
    !isBoundLabelElement(el) &&
    'text' in el &&
    typeof el.text === 'string' &&
    'fontSize' in el &&
    'lineHeight' in el
  );
}

function updateElementForStylePatch(
  el: WhiteboardElement,
  patch: StyleChangePatch,
  measureText: MeasureEnv['measureText']
): WhiteboardElement {
  if (isElementStyleKey(patch.key)) {
    if (!isBaseElement(el)) return el;
    return {
      ...el,
      style: {
        ...el.style,
        [patch.key]: patch.value
      }
    };
  }

  const next = {
    ...el,
    [patch.key]: patch.value
  } as WhiteboardElement;

  if (
    (patch.key === 'font' || patch.key === 'fontSize') &&
    isStandaloneTextElement(next) &&
    next.text.length > 0
  ) {
    const measured = measureText({
      text: next.text,
      font: next.font,
      fontSize: next.fontSize,
      lineHeight: next.lineHeight,
      maxWidth: next.autoResize ? undefined : Math.max(1, next.width)
    });
    const minLineHeight = next.fontSize * next.lineHeight;
    return {
      ...next,
      width: next.autoResize ? Math.max(1, roundCoord(measured.width)) : next.width,
      height: next.autoResize
        ? Math.max(minLineHeight, roundCoord(measured.height))
        : Math.max(minLineHeight, roundCoord(Math.max(next.height, measured.height)))
    };
  }

  if (patch.key === 'startHead' || patch.key === 'endHead' || patch.key === 'pathType') {
    return next as ArrowElement;
  }

  return next;
}

/**
 * Apply a style property change to an element array (used for pending preview edits).
 */
export function applyStylePatchToElements(
  elements: readonly WhiteboardElement[],
  targetIds: ReadonlySet<string>,
  patch: StyleChangePatch,
  getElementDefinition: (type: string) => ElementDefinition | undefined,
  measureText: MeasureEnv['measureText']
): WhiteboardElement[] {
  if (targetIds.size === 0) return [...elements];
  let changed = false;
  const next = elements.map(el => {
    if (!targetIds.has(el.id)) return el;
    const def = getElementDefinition(el.type);
    if (!def || !def.capabilities.styles.includes(patch.key)) return el;
    const updated = updateElementForStylePatch(el, patch, measureText);
    if (updated !== el) {
      changed = true;
    }
    return updated;
  });
  return changed ? next : [...elements];
}

/**
 * Apply a style property change to every target element whose capabilities declare that `StyleKey`.
 * Runs inside a single `session.commit` entry.
 */
export function applyStylePatchToScene(
  scene: WhiteboardScene,
  targetIds: ReadonlySet<string>,
  patch: StyleChangePatch,
  getElementDefinition: (type: string) => ElementDefinition | undefined,
  measureText: MeasureEnv['measureText']
): WhiteboardScene {
  if (targetIds.size === 0) return scene;
  const updates = new Map<string, WhiteboardElement>();

  for (const el of scene.elements) {
    if (!targetIds.has(el.id)) continue;
    const def = getElementDefinition(el.type);
    if (!def || !def.capabilities.styles.includes(patch.key)) continue;
    const updated = updateElementForStylePatch(el, patch, measureText);
    if (updated !== el) {
      updates.set(el.id, updated);
    }
  }

  return replaceElementsInScene(scene, updates);
}
