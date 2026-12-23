import {
  isKnownElement,
  type ArrowElement,
  type BaseElement,
  type ElementBinding,
  type PointTuple,
  type TextElement,
  type WhiteboardElement,
  type WhiteboardScene
} from '@ext/whiteboard/shared/format';
import type { ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { getRenderedLinearPoints } from '@ext/whiteboard/renderer/elements/shared/linearPath';
import type { ElementDefinition } from '@ext/whiteboard/renderer/elements/types';
import {
  DEFAULT_BINDING_GAP,
  computeBindingAxis,
  getElementUnrotatedBox,
  resolveBindingPoint
} from './binding';
import type { MeasureEnv } from './drawOps';
import { boundsCenter, rotatePoint, toLocalPoint, type Bounds, type Point } from './geometry';
import { pinResizedElementToFixedPoint } from './handles';
import {
  computeArrowPointAtPosition,
  computeContainerLabelLayout,
  getContainerTextBox,
  isBaseElement
} from './textLayout';

const COORD_EPSILON = 1e-6;
const MAX_GROW_ITERATIONS = 4;
const MAX_BINDING_PASSES = 2;

export interface ReconcilerOptions {
  elements: ElementRegistry;
  env: MeasureEnv;
  bindingGap?: number;
}

export type SceneReconciler = (previous: WhiteboardScene, next: WhiteboardScene) => WhiteboardScene;

type LinearContainerElement = WhiteboardElement & { points: PointTuple[] };

function isTextElement(element: WhiteboardElement): element is TextElement {
  return element.type === 'text';
}

function isLabelElement(
  element: WhiteboardElement
): element is TextElement & { containerId: string } {
  return isTextElement(element) && element.containerId !== undefined;
}

function hasMeasurableLabelFields(label: TextElement): boolean {
  return (
    isBaseElement(label) &&
    typeof label.text === 'string' &&
    typeof label.fontSize === 'number' &&
    Number.isFinite(label.fontSize) &&
    typeof label.lineHeight === 'number' &&
    Number.isFinite(label.lineHeight)
  );
}

function hasPointsArray(element: WhiteboardElement): element is LinearContainerElement {
  return 'points' in element && Array.isArray((element as { points?: unknown }).points);
}

function isArrowElement(element: WhiteboardElement): element is ArrowElement {
  return element.type === 'arrow' && hasPointsArray(element);
}

function isRegisteredOrKnown(element: WhiteboardElement, registry: ElementRegistry): boolean {
  return registry.has(element.type) || isKnownElement(element);
}

function approxEqual(a: number, b: number): boolean {
  return Math.abs(a - b) <= COORD_EPSILON;
}

function pointsApproxEqual(a: Point, b: Point): boolean {
  return approxEqual(a.x, b.x) && approxEqual(a.y, b.y);
}

function bindingsEqual(a: ElementBinding | undefined, b: ElementBinding | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.elementId === b.elementId &&
    a.mode === b.mode &&
    a.axis === b.axis &&
    approxEqual(a.anchor[0], b.anchor[0]) &&
    approxEqual(a.anchor[1], b.anchor[1])
  );
}

function pointTuplesEqual(a: readonly PointTuple[], b: readonly PointTuple[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!approxEqual(a[i][0], b[i][0]) || !approxEqual(a[i][1], b[i][1])) {
      return false;
    }
  }
  return true;
}

function hasElementGeometryChanged(prev: WhiteboardElement, next: WhiteboardElement): boolean {
  if (prev === next) return false;
  if (
    !approxEqual(prev.x, next.x) ||
    !approxEqual(prev.y, next.y) ||
    !approxEqual(prev.width, next.width) ||
    !approxEqual(prev.height, next.height) ||
    !approxEqual(prev.angle ?? 0, next.angle ?? 0) ||
    prev.style?.corners !== next.style?.corners ||
    (prev as { pathType?: unknown }).pathType !== (next as { pathType?: unknown }).pathType
  ) {
    return true;
  }
  if (hasPointsArray(prev) && hasPointsArray(next)) {
    return !pointTuplesEqual(prev.points, next.points);
  }
  return false;
}

function omitContainerLink(label: TextElement): TextElement {
  const clone: TextElement = { ...label };
  delete clone.containerId;
  delete clone.labelPosition;
  return clone;
}

function omitBindings(arrow: ArrowElement, dropStart: boolean, dropEnd: boolean): ArrowElement {
  const clone: ArrowElement = { ...arrow };
  if (dropStart) {
    delete clone.startBinding;
  }
  if (dropEnd) {
    delete clone.endBinding;
  }
  return clone;
}

function isValidBindingTarget(
  arrowId: string,
  binding: ElementBinding,
  workMap: ReadonlyMap<string, WhiteboardElement>,
  registry: ElementRegistry
): boolean {
  if (binding.elementId === arrowId) return false;
  const target = workMap.get(binding.elementId);
  if (!target) return false;
  const targetDef = registry.get(target.type);
  if (targetDef) {
    return targetDef.capabilities.bindable;
  }
  // Preserve bindings referencing unknown elements that still exist in the scene.
  return !isKnownElement(target);
}

function growContainerToFitHeight(
  container: BaseElement,
  containerDef: ElementDefinition,
  requiredTextHeight: number,
  env: MeasureEnv
): BaseElement {
  const initialBox = getContainerTextBox(container, containerDef);
  if (requiredTextHeight <= initialBox.height + COORD_EPSILON) {
    return container;
  }

  let current = container;
  for (let iter = 0; iter < MAX_GROW_ITERATIONS; iter += 1) {
    const box = getContainerTextBox(current, containerDef);
    const deficit = requiredTextHeight - box.height;
    if (deficit <= COORD_EPSILON) break;

    let delta = deficit;
    if (iter > 0) {
      const gainedTextHeight = box.height - initialBox.height;
      const gainedTotalHeight = current.height - container.height;
      if (gainedTextHeight > COORD_EPSILON && gainedTotalHeight > COORD_EPSILON) {
        delta = Math.max(deficit, deficit * (gainedTotalHeight / gainedTextHeight));
      }
    }

    const beforeBox: Bounds = {
      x: current.x,
      y: current.y,
      width: current.width,
      height: current.height
    };
    const nextBounds: Bounds = {
      x: current.x,
      y: current.y,
      width: current.width,
      height: current.height + delta
    };
    const resizedRaw = containerDef.resize(
      current,
      {
        kind: 'box',
        bounds: nextBounds,
        handle: 's'
      },
      env
    );
    const resized = pinResizedElementToFixedPoint(beforeBox, 's', nextBounds, resizedRaw, false);

    if (resized.height <= current.height + COORD_EPSILON) break;
    current = resized;
  }

  return current;
}

function updateBoxLabelGeometry(
  label: TextElement,
  bounds: Bounds,
  containerBounds: Bounds,
  containerAngle: number
): TextElement {
  let targetX = bounds.x;
  let targetY = bounds.y;
  if (containerAngle !== 0) {
    const labelCenter = boundsCenter(bounds);
    const rotatedCenter = rotatePoint(labelCenter, boundsCenter(containerBounds), containerAngle);
    targetX = rotatedCenter.x - bounds.width / 2;
    targetY = rotatedCenter.y - bounds.height / 2;
  }

  if (
    approxEqual(label.x, targetX) &&
    approxEqual(label.y, targetY) &&
    approxEqual(label.width, bounds.width) &&
    approxEqual(label.height, bounds.height) &&
    approxEqual(label.angle, containerAngle)
  ) {
    return label;
  }
  return {
    ...label,
    x: targetX,
    y: targetY,
    width: bounds.width,
    height: bounds.height,
    angle: containerAngle
  };
}

function getWorldPointTuple(arrow: ArrowElement, index: number): Point | undefined {
  const tuple = arrow.points[index];
  if (!tuple) return undefined;
  return { x: arrow.x + tuple[0], y: arrow.y + tuple[1] };
}

function getWorldEndpoint(arrow: ArrowElement, side: 'start' | 'end'): Point | undefined {
  if (arrow.points.length === 0) return undefined;
  return getWorldPointTuple(arrow, side === 'start' ? 0 : arrow.points.length - 1);
}

function computeOrbitFallbackDirection(
  arrow: ArrowElement,
  side: 'start' | 'end',
  target: WhiteboardElement,
  targetDef: ElementDefinition
): Point | undefined {
  const targetBox = getElementUnrotatedBox(target, targetDef);
  const targetAngle = target.angle ?? 0;
  const localCenter = boundsCenter({
    x: 0,
    y: 0,
    width: targetBox.width,
    height: targetBox.height
  });

  const candidateIndices: number[] = [];
  if (side === 'start') {
    for (let i = 1; i < arrow.points.length; i += 1) candidateIndices.push(i);
  } else {
    for (let i = arrow.points.length - 2; i >= 0; i -= 1) candidateIndices.push(i);
  }
  for (const idx of candidateIndices) {
    const worldPt = getWorldPointTuple(arrow, idx);
    if (!worldPt) continue;
    const localPt = toLocalPoint(worldPt, targetBox, targetAngle);
    const dx = localPt.x - localCenter.x;
    const dy = localPt.y - localCenter.y;
    if (Math.hypot(dx, dy) > COORD_EPSILON) {
      return { x: dx, y: dy };
    }
  }
  return undefined;
}

function arrowsHaveSameGeometry(a: ArrowElement, b: ArrowElement): boolean {
  return (
    approxEqual(a.x, b.x) &&
    approxEqual(a.y, b.y) &&
    approxEqual(a.width, b.width) &&
    approxEqual(a.height, b.height) &&
    pointTuplesEqual(a.points, b.points) &&
    bindingsEqual(a.startBinding, b.startBinding) &&
    bindingsEqual(a.endBinding, b.endBinding)
  );
}

function reconcileArrowBindingSide(
  arrow: ArrowElement,
  side: 'start' | 'end',
  prevArrow: ArrowElement | undefined,
  prevById: ReadonlyMap<string, WhiteboardElement>,
  workMap: ReadonlyMap<string, WhiteboardElement>,
  grewTargetIds: ReadonlySet<string>,
  changedBindableIds: ReadonlySet<string>,
  registry: ElementRegistry,
  env: MeasureEnv,
  bindingGap: number
): ArrowElement {
  const binding = side === 'start' ? arrow.startBinding : arrow.endBinding;
  if (!binding) return arrow;

  const target = workMap.get(binding.elementId);
  if (!target) return arrow;

  const targetDef = registry.get(target.type);
  if (!targetDef || !targetDef.capabilities.bindable) return arrow;

  const arrowDef = registry.get(arrow.type);
  if (!arrowDef) return arrow;

  const prevTarget = prevById.get(target.id);
  const prevBinding = side === 'start' ? prevArrow?.startBinding : prevArrow?.endBinding;
  const arrowMovedOrReshaped = !prevArrow || hasElementGeometryChanged(prevArrow, arrow);
  const shouldCheck =
    grewTargetIds.has(target.id) ||
    changedBindableIds.has(target.id) ||
    !prevTarget ||
    hasElementGeometryChanged(prevTarget, target) ||
    arrowMovedOrReshaped ||
    !bindingsEqual(prevBinding, binding);

  if (!shouldCheck) return arrow;

  const computedAxis = computeBindingAxis(binding.anchor, target.angle ?? 0);
  const refreshedBinding: ElementBinding = { ...binding };
  if (computedAxis !== undefined) {
    refreshedBinding.axis = computedAxis;
  } else {
    delete refreshedBinding.axis;
  }

  const fallbackDirection = computeOrbitFallbackDirection(arrow, side, target, targetDef);
  const targetPoint = resolveBindingPoint(target, targetDef, refreshedBinding, {
    gap: bindingGap,
    fallbackDirection
  });
  const currentPoint = getWorldEndpoint(arrow, side);
  if (
    currentPoint &&
    pointsApproxEqual(currentPoint, targetPoint) &&
    bindingsEqual(binding, refreshedBinding)
  ) {
    return arrow;
  }

  const resized = arrowDef.resize(
    arrow,
    {
      kind: 'endpoint',
      handle: side,
      point: targetPoint,
      binding: refreshedBinding
    },
    env
  ) as ArrowElement;

  const withBinding: ArrowElement =
    side === 'start'
      ? bindingsEqual(resized.startBinding, refreshedBinding)
        ? resized
        : { ...resized, startBinding: refreshedBinding }
      : bindingsEqual(resized.endBinding, refreshedBinding)
        ? resized
        : { ...resized, endBinding: refreshedBinding };

  return arrowsHaveSameGeometry(arrow, withBinding) ? arrow : withBinding;
}

function reconcileArrowLabel(
  label: TextElement,
  container: LinearContainerElement,
  env: MeasureEnv
): TextElement {
  const anchorPt = computeArrowPointAtPosition(
    getRenderedLinearPoints(container),
    { x: container.x, y: container.y },
    label.labelPosition ?? 0.5
  );
  const fixedWidth = !label.autoResize && label.width > 0 ? label.width : undefined;
  const measured = env.measureText({
    text: label.text,
    font: label.font,
    fontSize: label.fontSize,
    lineHeight: label.lineHeight,
    maxWidth: fixedWidth
  });

  const nextWidth = fixedWidth ?? measured.width;
  const nextHeight = measured.height;
  const nextX = anchorPt.x - nextWidth / 2;
  const nextY = anchorPt.y - nextHeight / 2;

  if (
    approxEqual(label.x, nextX) &&
    approxEqual(label.y, nextY) &&
    approxEqual(label.width, nextWidth) &&
    approxEqual(label.height, nextHeight)
  ) {
    return label;
  }

  return {
    ...label,
    x: nextX,
    y: nextY,
    width: nextWidth,
    height: nextHeight
  };
}

function collectLabelsAndSurvivors(
  nextElements: readonly WhiteboardElement[],
  rawNextById: ReadonlyMap<string, WhiteboardElement>,
  nextIds: ReadonlySet<string>,
  workMap: Map<string, WhiteboardElement>,
  registry: ElementRegistry
): {
  survivingOrder: WhiteboardElement[];
  labelsByContainer: Map<string, TextElement[]>;
} {
  const deletedLabelIds = new Set<string>();
  let removedAny = true;
  while (removedAny) {
    removedAny = false;
    for (const el of nextElements) {
      if (deletedLabelIds.has(el.id) || !isLabelElement(el)) continue;
      if (
        el.containerId === el.id ||
        !nextIds.has(el.containerId) ||
        deletedLabelIds.has(el.containerId)
      ) {
        deletedLabelIds.add(el.id);
        workMap.delete(el.id);
        removedAny = true;
      }
    }
  }

  const survivingOrder: WhiteboardElement[] = [];
  const labelsByContainer = new Map<string, TextElement[]>();

  for (const el of nextElements) {
    if (deletedLabelIds.has(el.id)) continue;
    if (isLabelElement(el)) {
      const container = rawNextById.get(el.containerId);
      const containerDef = container ? registry.get(container.type) : undefined;
      const invalidTarget =
        !container ||
        isLabelElement(container) ||
        (containerDef !== undefined && !containerDef.capabilities.labelable);
      if (invalidTarget) {
        const unbound = omitContainerLink(el);
        workMap.set(el.id, unbound);
        survivingOrder.push(unbound);
        continue;
      }
      const list = labelsByContainer.get(el.containerId);
      if (list) {
        list.push(el);
      } else {
        labelsByContainer.set(el.containerId, [el]);
      }
    }
    survivingOrder.push(el);
  }

  return { survivingOrder, labelsByContainer };
}

function unbindInvalidArrows(
  survivingOrder: readonly WhiteboardElement[],
  workMap: Map<string, WhiteboardElement>,
  registry: ElementRegistry
): void {
  for (const el of survivingOrder) {
    if (!isArrowElement(el) || !registry.has(el.type)) continue;
    const dropStart =
      el.startBinding !== undefined &&
      !isValidBindingTarget(el.id, el.startBinding, workMap, registry);
    const dropEnd =
      el.endBinding !== undefined && !isValidBindingTarget(el.id, el.endBinding, workMap, registry);
    if (dropStart || dropEnd) {
      workMap.set(el.id, omitBindings(el, dropStart, dropEnd));
    }
  }
}

function reconcileBoxContainerLabels(
  labelsByContainer: ReadonlyMap<string, TextElement[]>,
  workMap: Map<string, WhiteboardElement>,
  registry: ElementRegistry,
  env: MeasureEnv
): Set<string> {
  const grewTargetIds = new Set<string>();
  for (const [containerId, labels] of labelsByContainer) {
    const container = workMap.get(containerId);
    if (!container || !isRegisteredOrKnown(container, registry) || !isBaseElement(container)) {
      continue;
    }

    const containerDef = registry.get(container.type);
    if (!containerDef || !containerDef.capabilities.labelable) continue;
    if (containerDef.capabilities.handles !== 'box') continue;

    let currentContainer: BaseElement = container;
    const primaryLabel = labels[0];
    if (hasMeasurableLabelFields(primaryLabel)) {
      const initialLayout = computeContainerLabelLayout(
        primaryLabel,
        currentContainer,
        containerDef,
        env
      );
      const grown = growContainerToFitHeight(
        currentContainer,
        containerDef,
        initialLayout.measured.height,
        env
      );
      if (grown !== currentContainer) {
        currentContainer = grown;
        workMap.set(containerId, currentContainer);
        grewTargetIds.add(containerId);
      }
    }

    for (let i = 0; i < labels.length; i += 1) {
      const label = labels[i];
      if (!hasMeasurableLabelFields(label)) continue;
      const layout = computeContainerLabelLayout(label, currentContainer, containerDef, env);
      const updatedLabel = updateBoxLabelGeometry(
        label,
        layout.bounds,
        getElementUnrotatedBox(currentContainer, containerDef),
        currentContainer.angle ?? 0
      );
      if (updatedLabel !== label) {
        workMap.set(label.id, updatedLabel);
        labels[i] = updatedLabel;
      }
    }
  }
  return grewTargetIds;
}

function reconcileBoundArrows(
  survivingOrder: readonly WhiteboardElement[],
  prevById: ReadonlyMap<string, WhiteboardElement>,
  workMap: Map<string, WhiteboardElement>,
  grewTargetIds: ReadonlySet<string>,
  registry: ElementRegistry,
  env: MeasureEnv,
  bindingGap: number
): void {
  let changedBindableIds = new Set<string>();
  for (let pass = 0; pass < MAX_BINDING_PASSES; pass += 1) {
    const nextChangedBindables = new Set<string>();

    for (const el of survivingOrder) {
      const current = workMap.get(el.id);
      if (!current || !isArrowElement(current) || !registry.has(current.type)) continue;
      if (!current.startBinding && !current.endBinding) continue;

      const prevArrowRaw = prevById.get(current.id);
      const prevArrow = prevArrowRaw && isArrowElement(prevArrowRaw) ? prevArrowRaw : undefined;

      const afterStart = reconcileArrowBindingSide(
        current,
        'start',
        prevArrow,
        prevById,
        workMap,
        grewTargetIds,
        changedBindableIds,
        registry,
        env,
        bindingGap
      );
      let updated = reconcileArrowBindingSide(
        afterStart,
        'end',
        prevArrow,
        prevById,
        workMap,
        grewTargetIds,
        changedBindableIds,
        registry,
        env,
        bindingGap
      );
      if (updated !== afterStart && updated.startBinding) {
        updated = reconcileArrowBindingSide(
          updated,
          'start',
          prevArrow,
          prevById,
          workMap,
          grewTargetIds,
          changedBindableIds,
          registry,
          env,
          bindingGap
        );
      }

      if (updated !== current) {
        workMap.set(current.id, updated);
        const def = registry.get(updated.type);
        if (def?.capabilities.bindable) {
          nextChangedBindables.add(updated.id);
        }
      }
    }

    if (nextChangedBindables.size === 0) break;
    changedBindableIds = nextChangedBindables;
  }
}

function reconcileLinearContainerLabels(
  labelsByContainer: ReadonlyMap<string, TextElement[]>,
  workMap: Map<string, WhiteboardElement>,
  registry: ElementRegistry,
  env: MeasureEnv
): void {
  for (const [containerId, labels] of labelsByContainer) {
    const container = workMap.get(containerId);
    if (!container || !isRegisteredOrKnown(container, registry)) continue;

    const containerDef = registry.get(container.type);
    if (containerDef && !containerDef.capabilities.labelable) continue;
    const isLinear =
      containerDef?.capabilities.handles === 'endpoints' ||
      (!containerDef?.textBox && hasPointsArray(container));
    if (!isLinear || !hasPointsArray(container)) continue;

    for (let i = 0; i < labels.length; i += 1) {
      const label = labels[i];
      if (!hasMeasurableLabelFields(label)) continue;
      const updatedLabel = reconcileArrowLabel(label, container, env);
      if (updatedLabel !== label) {
        workMap.set(label.id, updatedLabel);
        labels[i] = updatedLabel;
      }
    }
  }
}

function reorderLabelsAboveContainers(
  survivingOrder: readonly WhiteboardElement[],
  labelsByContainer: ReadonlyMap<string, TextElement[]>,
  workMap: ReadonlyMap<string, WhiteboardElement>
): WhiteboardElement[] {
  const reordered: WhiteboardElement[] = [];
  for (const el of survivingOrder) {
    if (isLabelElement(el)) continue;
    const currentEl = workMap.get(el.id);
    if (!currentEl) continue;
    reordered.push(currentEl);

    const attachedLabels = labelsByContainer.get(el.id);
    if (attachedLabels) {
      for (const label of attachedLabels) {
        const currentLabel = workMap.get(label.id);
        if (currentLabel) reordered.push(currentLabel);
      }
    }
  }
  return reordered;
}

/**
 * Create a pure scene reconciler driven exclusively by `ElementDefinition` capabilities
 * and `MeasureEnv`. Enforces label ownership, container growth, bound arrow tracking,
 * arrow label arc-length placement and label layer ordering in one idempotent pass.
 */
export function createReconciler(options: ReconcilerOptions): SceneReconciler {
  const { elements: registry, env } = options;
  const bindingGap = Math.max(0, options.bindingGap ?? DEFAULT_BINDING_GAP);

  return (previous: WhiteboardScene, next: WhiteboardScene): WhiteboardScene => {
    const prevById = new Map<string, WhiteboardElement>();
    for (const el of previous.elements) {
      prevById.set(el.id, el);
    }

    const rawNextById = new Map<string, WhiteboardElement>();
    const workMap = new Map<string, WhiteboardElement>();
    const nextIds = new Set<string>();
    for (const el of next.elements) {
      nextIds.add(el.id);
      rawNextById.set(el.id, el);
      workMap.set(el.id, el);
    }

    const { survivingOrder, labelsByContainer } = collectLabelsAndSurvivors(
      next.elements,
      rawNextById,
      nextIds,
      workMap,
      registry
    );
    unbindInvalidArrows(survivingOrder, workMap, registry);
    const grewTargetIds = reconcileBoxContainerLabels(labelsByContainer, workMap, registry, env);
    reconcileBoundArrows(
      survivingOrder,
      prevById,
      workMap,
      grewTargetIds,
      registry,
      env,
      bindingGap
    );
    reconcileLinearContainerLabels(labelsByContainer, workMap, registry, env);
    const reordered = reorderLabelsAboveContainers(survivingOrder, labelsByContainer, workMap);

    if (reordered.length === next.elements.length) {
      let allIdentical = true;
      for (let i = 0; i < reordered.length; i += 1) {
        if (reordered[i] !== next.elements[i]) {
          allIdentical = false;
          break;
        }
      }
      if (allIdentical) return next;
    }

    return {
      ...next,
      elements: reordered
    };
  };
}
