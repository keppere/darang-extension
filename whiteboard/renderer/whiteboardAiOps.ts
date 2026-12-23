import {
  DEFAULT_ELEMENT_STYLE,
  type ArrowElement,
  type ElementBinding,
  type LineElement,
  type PointTuple,
  type TextElement,
  type WhiteboardElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type {
  AIWhiteboardElementInput,
  AIWhiteboardElementUpdate,
  WhiteboardZOrderOp
} from '@ext/whiteboard/shared/ai';
import {
  computeBindingAxis,
  getElementUnrotatedBox,
  resolveBindingPoint
} from '@ext/whiteboard/renderer/core/binding';
import type { MeasureEnv } from '@ext/whiteboard/renderer/core/drawOps';
import { boundsCenter, type Point } from '@ext/whiteboard/renderer/core/geometry';
import { groupElements, ungroupElements } from '@ext/whiteboard/renderer/core/grouping';
import {
  isBaseElement,
  isBoundLabelElement,
  roundElementCoords
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import {
  buildCommittedTextElement,
  findBoundLabelForContainer
} from '@ext/whiteboard/renderer/core/textEditing';
import { reorderElements } from '@ext/whiteboard/renderer/core/zorder';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  normalizePointsToOrigin,
  normalizeWorldPoints
} from '@ext/whiteboard/renderer/elements/shared/linear';

export interface WhiteboardAiOpsDeps {
  elements: ElementRegistry;
  measureEnv: MeasureEnv;
  nextId: () => string;
  nextSeed: () => number;
}

function getRequiredDef(registry: ElementRegistry, type: string): ElementDefinition {
  const def = registry.get(type);
  if (!def) {
    throw new Error(`Unsupported whiteboard element type "${type}".`);
  }
  return def;
}

function getBindableTarget(
  targetId: string,
  byId: ReadonlyMap<string, WhiteboardElement>,
  registry: ElementRegistry
): { target: WhiteboardElement; def: ElementDefinition } {
  const target = byId.get(targetId);
  if (!target) {
    throw new Error(`Referenced target element "${targetId}" does not exist on this whiteboard.`);
  }
  const def = registry.get(target.type);
  if (!def || !def.capabilities.bindable) {
    throw new Error(`Element "${targetId}" (${target.type}) cannot have an arrow bound to it.`);
  }
  return { target, def };
}

function elementCenter(el: WhiteboardElement, def: ElementDefinition): Point {
  return boundsCenter(getElementUnrotatedBox(el, def));
}

function autoFacingAnchor(from: Point, to: Point): PointTuple {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0 ? [1, 0.5] : [0, 0.5];
  }
  return dy >= 0 ? [0.5, 1] : [0.5, 0];
}

function buildOrbitBinding(target: WhiteboardElement, anchor: PointTuple): ElementBinding {
  const axis = computeBindingAxis(anchor, target.angle ?? 0);
  return {
    elementId: target.id,
    anchor,
    mode: 'orbit',
    ...(axis !== undefined ? { axis } : {})
  };
}

function createBoundLabelElement(
  container: WhiteboardElement,
  containerDef: ElementDefinition,
  textValue: string,
  options: {
    font?: TextElement['font'];
    fontSize?: number;
    align?: TextElement['align'];
    verticalAlign?: TextElement['verticalAlign'];
    labelPosition?: number;
    stroke?: TextElement['style']['stroke'];
  },
  deps: WhiteboardAiOpsDeps
): TextElement {
  const textDef = getRequiredDef(deps.elements, 'text');
  const isEndpoint = containerDef.capabilities.handles === 'endpoints';
  const created = textDef.createDefault({
    id: deps.nextId(),
    x: container.x,
    y: container.y,
    ...(isEndpoint
      ? { width: 0, height: 0 }
      : { width: container.width, height: container.height }),
    seed: deps.nextSeed(),
    style: { stroke: options.stroke ?? DEFAULT_ELEMENT_STYLE.stroke },
    text: textValue,
    font: options.font,
    fontSize: options.fontSize,
    align: options.align ?? 'center',
    verticalAlign: options.verticalAlign ?? 'middle',
    autoResize: isEndpoint,
    containerId: container.id,
    ...(isEndpoint ? { labelPosition: options.labelPosition ?? 0.5 } : {})
  }) as TextElement;
  return roundElementCoords(created);
}

function createNonArrowElements(
  input: AIWhiteboardElementInput,
  finalId: string,
  deps: WhiteboardAiOpsDeps
): WhiteboardElement[] {
  const def = getRequiredDef(deps.elements, input.type);

  if (input.type === 'text') {
    const autoResize = input.width === undefined;
    const rawText = def.createDefault({
      id: finalId,
      x: input.x ?? 0,
      y: input.y ?? 0,
      width: input.width,
      height: input.height,
      seed: deps.nextSeed(),
      style: input.style,
      text: input.text ?? '',
      font: input.font,
      fontSize: input.fontSize,
      align: input.align,
      verticalAlign: input.verticalAlign,
      autoResize
    }) as TextElement;
    const withAngle = input.angle !== undefined ? { ...rawText, angle: input.angle } : rawText;
    const committed = buildCommittedTextElement(
      withAngle,
      withAngle.text,
      [],
      deps.elements,
      deps.measureEnv.measureText
    );
    return [roundElementCoords(committed)];
  }

  const created = def.createDefault({
    id: finalId,
    x: input.x ?? 0,
    y: input.y ?? 0,
    width: input.width,
    height: input.height,
    seed: deps.nextSeed(),
    style: input.style,
    points: input.points,
    pathType: input.pathType
  });

  const withAngle =
    input.angle !== undefined && input.type !== 'line'
      ? { ...created, angle: input.angle }
      : created;
  const rounded = roundElementCoords(withAngle);

  if (
    def.capabilities.labelable &&
    def.capabilities.handles === 'box' &&
    typeof input.label === 'string' &&
    input.label.length > 0
  ) {
    const labelEl = createBoundLabelElement(
      rounded,
      def,
      input.label,
      {
        font: input.font,
        fontSize: input.fontSize,
        align: input.align,
        verticalAlign: input.verticalAlign,
        stroke: input.style?.stroke
      },
      deps
    );
    return [rounded, labelEl];
  }

  return [rounded];
}

function createArrowElements(
  input: AIWhiteboardElementInput,
  finalId: string,
  idMap: ReadonlyMap<string, string>,
  byId: ReadonlyMap<string, WhiteboardElement>,
  deps: WhiteboardAiOpsDeps
): WhiteboardElement[] {
  const arrowDef = getRequiredDef(deps.elements, 'arrow');

  const resolvedStartId = input.startElementId
    ? (idMap.get(input.startElementId) ?? input.startElementId)
    : undefined;
  const resolvedEndId = input.endElementId
    ? (idMap.get(input.endElementId) ?? input.endElementId)
    : undefined;

  const startInfo = resolvedStartId
    ? getBindableTarget(resolvedStartId, byId, deps.elements)
    : undefined;
  const endInfo = resolvedEndId ? getBindableTarget(resolvedEndId, byId, deps.elements) : undefined;

  const fallbackOrigin: Point = { x: input.x ?? 0, y: input.y ?? 0 };
  const rawPts = input.points;
  const fallbackStart: Point =
    rawPts && rawPts.length >= 2
      ? { x: fallbackOrigin.x + rawPts[0][0], y: fallbackOrigin.y + rawPts[0][1] }
      : fallbackOrigin;
  const fallbackEnd: Point =
    rawPts && rawPts.length >= 2
      ? {
          x: fallbackOrigin.x + rawPts[rawPts.length - 1][0],
          y: fallbackOrigin.y + rawPts[rawPts.length - 1][1]
        }
      : {
          x: fallbackStart.x + (input.width ?? 100),
          y: fallbackStart.y + (input.height ?? 0)
        };

  const startCenter = startInfo ? elementCenter(startInfo.target, startInfo.def) : fallbackStart;
  const endCenter = endInfo ? elementCenter(endInfo.target, endInfo.def) : fallbackEnd;

  let startBinding: ElementBinding | undefined;
  let startWorld = fallbackStart;
  if (startInfo) {
    const anchor = input.startAnchor ?? autoFacingAnchor(startCenter, endCenter);
    startBinding = buildOrbitBinding(startInfo.target, anchor);
    startWorld = resolveBindingPoint(startInfo.target, startInfo.def, startBinding);
  }

  let endBinding: ElementBinding | undefined;
  let endWorld = fallbackEnd;
  if (endInfo) {
    const anchor = input.endAnchor ?? autoFacingAnchor(endCenter, startCenter);
    endBinding = buildOrbitBinding(endInfo.target, anchor);
    endWorld = resolveBindingPoint(endInfo.target, endInfo.def, endBinding);
  }

  const worldPoints: Point[] =
    rawPts && rawPts.length > 2
      ? [
          startWorld,
          ...rawPts.slice(1, -1).map(([px, py]) => ({
            x: fallbackOrigin.x + px,
            y: fallbackOrigin.y + py
          })),
          endWorld
        ]
      : [startWorld, endWorld];

  const norm = normalizeWorldPoints(worldPoints);
  const arrow = roundElementCoords(
    arrowDef.createDefault({
      id: finalId,
      x: norm.x,
      y: norm.y,
      width: norm.width,
      height: norm.height,
      points: norm.points,
      seed: deps.nextSeed(),
      style: input.style,
      pathType: input.pathType,
      startHead: input.startHead,
      endHead: input.endHead,
      startBinding,
      endBinding
    }) as ArrowElement
  );

  if (typeof input.label === 'string' && input.label.length > 0) {
    const labelEl = createBoundLabelElement(
      arrow,
      arrowDef,
      input.label,
      {
        font: input.font,
        fontSize: input.fontSize,
        align: input.align,
        verticalAlign: input.verticalAlign,
        labelPosition: input.labelPosition,
        stroke: input.style?.stroke
      },
      deps
    );
    return [arrow, labelEl];
  }

  return [arrow];
}

/** Add elements (including auto-bound arrows and box/arrow labels) to `scene`. */
export function addElementsToScene(
  scene: WhiteboardScene,
  inputs: readonly AIWhiteboardElementInput[],
  deps: WhiteboardAiOpsDeps
): { scene: WhiteboardScene; elementIds: string[] } {
  const usedIds = new Set(scene.elements.map(el => el.id));
  const idMap = new Map<string, string>();
  const finalIds: string[] = [];

  for (const input of inputs) {
    const requested = input.id?.trim();
    const finalId = requested && !usedIds.has(requested) ? requested : deps.nextId();
    usedIds.add(finalId);
    if (requested && !idMap.has(requested)) {
      idMap.set(requested, finalId);
    }
    finalIds.push(finalId);
  }

  const byId = new Map<string, WhiteboardElement>();
  for (const el of scene.elements) {
    byId.set(el.id, el);
  }

  const nonArrowEntries: Array<{ index: number; elements: WhiteboardElement[] }> = [];
  for (let i = 0; i < inputs.length; i += 1) {
    if (inputs[i].type === 'arrow') continue;
    const created = createNonArrowElements(inputs[i], finalIds[i], deps);
    for (const el of created) {
      byId.set(el.id, el);
    }
    nonArrowEntries.push({ index: i, elements: created });
  }

  const addedNonArrow: WhiteboardElement[] = [];
  for (const entry of nonArrowEntries) {
    addedNonArrow.push(...entry.elements);
  }

  const addedArrows: WhiteboardElement[] = [];
  for (let i = 0; i < inputs.length; i += 1) {
    if (inputs[i].type !== 'arrow') continue;
    const created = createArrowElements(inputs[i], finalIds[i], idMap, byId, deps);
    for (const el of created) {
      byId.set(el.id, el);
    }
    addedArrows.push(...created);
  }

  return {
    scene: {
      ...scene,
      elements: [...scene.elements, ...addedNonArrow, ...addedArrows]
    },
    elementIds: finalIds
  };
}

function updateArrowBindings(
  arrow: ArrowElement,
  update: AIWhiteboardElementUpdate,
  byId: ReadonlyMap<string, WhiteboardElement>,
  deps: WhiteboardAiOpsDeps
): ArrowElement {
  const arrowDef = getRequiredDef(deps.elements, 'arrow');
  let next = arrow;

  const applySide = (side: 'start' | 'end') => {
    const targetIdInput = side === 'start' ? update.startElementId : update.endElementId;
    const anchorInput = side === 'start' ? update.startAnchor : update.endAnchor;
    const currentBinding = side === 'start' ? next.startBinding : next.endBinding;

    if (targetIdInput === '') {
      const copy: ArrowElement = { ...next };
      if (side === 'start') delete copy.startBinding;
      else delete copy.endBinding;
      next = copy;
      return;
    }

    const effectiveTargetId = targetIdInput ?? currentBinding?.elementId;
    if (!effectiveTargetId || (targetIdInput === undefined && anchorInput === undefined)) {
      return;
    }
    if (effectiveTargetId === next.id) {
      throw new Error(`Arrow "${next.id}" cannot bind to itself.`);
    }

    const { target, def } = getBindableTarget(effectiveTargetId, byId, deps.elements);
    const otherEndpointIndex = side === 'start' ? next.points.length - 1 : 0;
    const otherPt = next.points[otherEndpointIndex] ?? [0, 0];
    const otherWorld: Point = { x: next.x + otherPt[0], y: next.y + otherPt[1] };
    const targetCenter = elementCenter(target, def);
    const anchor =
      anchorInput ?? currentBinding?.anchor ?? autoFacingAnchor(targetCenter, otherWorld);
    const binding = buildOrbitBinding(target, anchor);
    const boundPoint = resolveBindingPoint(target, def, binding);

    next = arrowDef.resize(
      next,
      {
        kind: 'endpoint',
        handle: side,
        point: boundPoint,
        binding
      },
      deps.measureEnv
    ) as ArrowElement;
  };

  applySide('start');
  applySide('end');
  return next;
}

function applySingleElementUpdate(
  el: WhiteboardElement,
  update: AIWhiteboardElementUpdate,
  elements: WhiteboardElement[],
  deps: WhiteboardAiOpsDeps
): WhiteboardElement[] {
  const def = getRequiredDef(deps.elements, el.type);
  const byId = new Map<string, WhiteboardElement>();
  for (const item of elements) byId.set(item.id, item);

  const nextX =
    update.x !== undefined ? update.x : update.dx !== undefined ? el.x + update.dx : el.x;
  const nextY =
    update.y !== undefined ? update.y : update.dy !== undefined ? el.y + update.dy : el.y;
  const nextAngle =
    el.type === 'line' || el.type === 'arrow'
      ? 0
      : update.angle !== undefined
        ? update.angle
        : (el.angle ?? 0);
  const baseStyle = isBaseElement(el) ? el.style : DEFAULT_ELEMENT_STYLE;
  const nextStyle = update.style ? { ...baseStyle, ...update.style } : baseStyle;

  let nextEl: WhiteboardElement = {
    ...el,
    x: nextX,
    y: nextY,
    angle: nextAngle,
    style: nextStyle
  };

  if (update.points !== undefined && 'points' in nextEl) {
    const norm = normalizePointsToOrigin({ x: nextX, y: nextY }, update.points);
    nextEl = {
      ...nextEl,
      x: norm.x,
      y: norm.y,
      width: norm.width,
      height: norm.height,
      points: norm.points
    } as LineElement | ArrowElement;
  } else if (
    (update.width !== undefined || update.height !== undefined) &&
    el.type !== 'text' &&
    isBaseElement(nextEl)
  ) {
    nextEl = def.resize(
      nextEl,
      {
        kind: 'box',
        bounds: {
          x: nextX,
          y: nextY,
          width: update.width ?? nextEl.width,
          height: update.height ?? nextEl.height
        },
        handle: 'se'
      },
      deps.measureEnv
    );
  }

  if (nextEl.type === 'text' && 'text' in nextEl) {
    const textEl = nextEl as TextElement;
    const patched: TextElement = {
      ...textEl,
      text: update.text ?? textEl.text,
      font: update.font ?? textEl.font,
      fontSize: update.fontSize ?? textEl.fontSize,
      align: update.align ?? textEl.align,
      verticalAlign: update.verticalAlign ?? textEl.verticalAlign,
      width: update.width ?? textEl.width,
      height: update.height ?? textEl.height,
      autoResize: update.width !== undefined ? false : textEl.autoResize
    };
    nextEl = buildCommittedTextElement(
      patched,
      patched.text,
      elements,
      deps.elements,
      deps.measureEnv.measureText
    );
  }

  if ((nextEl.type === 'line' || nextEl.type === 'arrow') && update.pathType !== undefined) {
    nextEl = { ...nextEl, pathType: update.pathType } as LineElement | ArrowElement;
  }

  if (nextEl.type === 'arrow' && 'points' in nextEl) {
    let arrow = nextEl as ArrowElement;
    if (update.startHead !== undefined) arrow = { ...arrow, startHead: update.startHead };
    if (update.endHead !== undefined) arrow = { ...arrow, endHead: update.endHead };
    arrow = updateArrowBindings(arrow, update, byId, deps);
    nextEl = arrow;
  }

  nextEl = roundElementCoords(nextEl);
  let nextList = elements.map(item => (item.id === el.id ? nextEl : item));

  if (def.capabilities.labelable) {
    if (update.label === '') {
      nextList = nextList.filter(
        item => !(isBoundLabelElement(item) && item.containerId === el.id)
      );
    } else {
      const existingLabel = findBoundLabelForContainer(nextList, el.id);
      const hasLabelStylePatch =
        update.font !== undefined ||
        update.fontSize !== undefined ||
        update.align !== undefined ||
        update.verticalAlign !== undefined ||
        update.labelPosition !== undefined ||
        update.style?.stroke !== undefined;

      if (existingLabel && (update.label !== undefined || hasLabelStylePatch)) {
        const updatedLabel: TextElement = roundElementCoords({
          ...existingLabel,
          text: update.label ?? existingLabel.text,
          font: update.font ?? existingLabel.font,
          fontSize: update.fontSize ?? existingLabel.fontSize,
          align: update.align ?? existingLabel.align,
          verticalAlign: update.verticalAlign ?? existingLabel.verticalAlign,
          ...(update.labelPosition !== undefined ? { labelPosition: update.labelPosition } : {}),
          ...(update.style?.stroke !== undefined
            ? { style: { ...existingLabel.style, stroke: update.style.stroke } }
            : {})
        });
        nextList = nextList.map(item => (item.id === existingLabel.id ? updatedLabel : item));
      } else if (!existingLabel && typeof update.label === 'string' && update.label.length > 0) {
        const createdLabel = createBoundLabelElement(
          nextEl,
          def,
          update.label,
          {
            font: update.font,
            fontSize: update.fontSize,
            align: update.align,
            verticalAlign: update.verticalAlign,
            labelPosition: update.labelPosition,
            stroke:
              update.style?.stroke ?? (isBaseElement(nextEl) ? nextEl.style.stroke : undefined)
          },
          deps
        );
        nextList = [...nextList, createdLabel];
      }
    }
  }

  if (update.zOrder !== undefined) {
    nextList = reorderElements(nextList, [el.id], update.zOrder as WhiteboardZOrderOp);
  }

  return nextList;
}

/** Patch existing elements (geometry, style, labels, bindings, z-order) in `scene`. */
export function updateElementsInScene(
  scene: WhiteboardScene,
  updates: readonly AIWhiteboardElementUpdate[],
  deps: WhiteboardAiOpsDeps
): { scene: WhiteboardScene; updatedIds: string[] } {
  const existingIds = new Set(scene.elements.map(el => el.id));
  const missing = updates.filter(u => !existingIds.has(u.id)).map(u => u.id);
  if (missing.length > 0) {
    throw new Error(
      `Element(s) not found on this whiteboard: ${missing.join(', ')}. Read the whiteboard scene to get current element ids.`
    );
  }

  let nextElements = [...scene.elements];
  const updatedIds: string[] = [];

  for (const update of updates) {
    const current = nextElements.find(el => el.id === update.id);
    if (!current) continue;
    nextElements = applySingleElementUpdate(current, update, nextElements, deps);
    updatedIds.push(update.id);
  }

  return {
    scene: {
      ...scene,
      elements: nextElements
    },
    updatedIds
  };
}

/** Delete elements matching `elementIds` from `scene`. */
export function deleteElementsFromScene(
  scene: WhiteboardScene,
  elementIds: readonly string[]
): { scene: WhiteboardScene; deletedCount: number } {
  const existingIds = new Set(scene.elements.map(el => el.id));
  const uniqueRequested = [...new Set(elementIds)];
  const missing = uniqueRequested.filter(id => !existingIds.has(id));
  if (missing.length > 0) {
    throw new Error(
      `Element(s) not found on this whiteboard: ${missing.join(', ')}. Read the whiteboard scene to get current element ids.`
    );
  }

  const removeSet = new Set(uniqueRequested);
  return {
    scene: {
      ...scene,
      elements: scene.elements.filter(el => !removeSet.has(el.id))
    },
    deletedCount: removeSet.size
  };
}

/** Group or ungroup `elementIds` in `scene`. */
export function groupElementsInScene(
  scene: WhiteboardScene,
  elementIds: readonly string[],
  action: 'group' | 'ungroup',
  deps: Pick<WhiteboardAiOpsDeps, 'nextId'>
): { scene: WhiteboardScene; groupId?: string } {
  const existingIds = new Set(scene.elements.map(el => el.id));
  const uniqueRequested = [...new Set(elementIds)];
  const missing = uniqueRequested.filter(id => !existingIds.has(id));
  if (missing.length > 0) {
    throw new Error(
      `Element(s) not found on this whiteboard: ${missing.join(', ')}. Read the whiteboard scene to get current element ids.`
    );
  }

  if (action === 'group') {
    const nonLabelIds = uniqueRequested.filter(id => {
      const el = scene.elements.find(item => item.id === id);
      return el && !isBoundLabelElement(el);
    });
    if (nonLabelIds.length < 2) {
      throw new Error('At least 2 non-label elements are required to create a group.');
    }
    const groupId = deps.nextId();
    return {
      scene: {
        ...scene,
        elements: groupElements(scene.elements, nonLabelIds, groupId)
      },
      groupId
    };
  }

  return {
    scene: {
      ...scene,
      elements: ungroupElements(scene.elements, uniqueRequested)
    }
  };
}

/** Remove every element from `scene`. */
export function clearWhiteboardScene(scene: WhiteboardScene): {
  scene: WhiteboardScene;
  clearedCount: number;
} {
  return {
    scene: {
      ...scene,
      elements: []
    },
    clearedCount: scene.elements.length
  };
}
