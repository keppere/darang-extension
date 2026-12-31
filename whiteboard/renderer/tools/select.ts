import type { WhiteboardElement } from '@ext/whiteboard/shared/format';
import {
  remapAndOffsetElements,
  type RemapElementsResult
} from '@ext/whiteboard/renderer/core/clipboardData';
import {
  isPrimaryModifier,
  type EditorContext,
  type KeyInput,
  type ScenePointerEvent
} from '@ext/whiteboard/renderer/core/editorContext';
import {
  boundsContainsBounds,
  normalizeBounds,
  subtractPoints,
  translateBounds,
  unionBounds,
  type Bounds
} from '@ext/whiteboard/renderer/core/geometry';
import {
  enterGroup,
  exitGroup,
  expandSelectionToGroups,
  selectByGroup
} from '@ext/whiteboard/renderer/core/grouping';
import {
  computeHandleResizeBounds,
  getBoxHandleCursor,
  hitTestBoxHandle,
  hitTestEndpointHandle,
  hitTestInteriorHandle,
  hitTestMiddleHandle,
  hitTestRotationHandle,
  pinResizedElementToFixedPoint
} from '@ext/whiteboard/renderer/core/handles';
import {
  canRotateSelection,
  getSelectionRotationFrame,
  type RotationFrame
} from '@ext/whiteboard/renderer/core/rotation';
import {
  collectBoundLabelElements,
  getElementBounds,
  isBaseElement,
  isBoundLabelElement,
  replaceElementsInScene,
  roundElementCoords,
  translateElement,
  unbindArrowIfTargetsNotMoved
} from '@ext/whiteboard/renderer/core/sceneHelpers';
import { snapMove, snapResize } from '@ext/whiteboard/renderer/core/snapping';
import {
  beginStandaloneTextEdit,
  beginTextEditForElement
} from '@ext/whiteboard/renderer/core/textEditing';
import { findTextTarget } from '@ext/whiteboard/renderer/core/textTarget';
import { elementRegistry, type ElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { computeBoxResize } from '@ext/whiteboard/renderer/elements/shared/shapeHelpers';
import type {
  BoxHandle,
  ElementDefinition,
  EndpointHandle
} from '@ext/whiteboard/renderer/elements/types';
import {
  isArrowWithBindings,
  createContextElementLookup,
  createSnapTargetsForContext,
  findTopmostHitElement,
  resolveElementDef
} from './helpers';
import {
  createEndpointResizeGesture,
  createInteriorPointGesture,
  createMiddleBendGesture,
  updateBoundArrowDraft
} from './select/linearGestures';
import { createFollowerDrafts } from './select/followerDrafts';
import { createRotateGesture } from './select/rotateGesture';
import type { Gesture, ToolDefinition } from './types';

export const SELECT_HIT_TOLERANCE_PX = 6;

export interface SelectToolOptions {
  elements?: ElementRegistry;
}

function collectSnapExcludeIds(
  elements: readonly WhiteboardElement[],
  rootIds: ReadonlySet<string>
): Set<string> {
  const excluded = new Set<string>(rootIds);
  for (const lbl of collectBoundLabelElements(elements, excluded)) {
    excluded.add(lbl.id);
  }
  for (const el of elements) {
    if (
      isArrowWithBindings(el) &&
      ((el.startBinding && excluded.has(el.startBinding.elementId)) ||
        (el.endBinding && excluded.has(el.endBinding.elementId)))
    ) {
      excluded.add(el.id);
    }
  }
  for (const lbl of collectBoundLabelElements(elements, excluded)) {
    excluded.add(lbl.id);
  }
  return excluded;
}

function createBoxResizeGesture(
  ctx: EditorContext,
  target: WhiteboardElement,
  def: ElementDefinition,
  handle: BoxHandle,
  downEvent: ScenePointerEvent,
  fallbackElements: ElementRegistry
): Gesture | null {
  if (!isBaseElement(target)) return null;
  const startBounds: Bounds = {
    x: target.x,
    y: target.y,
    width: target.width,
    height: target.height
  };
  const excludeIds = collectSnapExcludeIds(ctx.getElements(), new Set([target.id]));
  const snapTargets = createSnapTargetsForContext(ctx, fallbackElements, excludeIds);
  const draftsOf = createFollowerDrafts(ctx, fallbackElements);
  let latestEvent = downEvent;

  const computeResized = (event: ScenePointerEvent, showGuides: boolean): WhiteboardElement => {
    const delta = subtractPoints(event.point, downEvent.point);
    const rawBounds = computeHandleResizeBounds(startBounds, handle, delta, {
      angle: target.angle,
      minSize: 1,
      fromCenter: event.modifiers.alt
    });

    let resizeBounds = rawBounds;
    if ((target.angle ?? 0) === 0 && !isPrimaryModifier(event.modifiers)) {
      const previewBox = computeBoxResize(startBounds, {
        kind: 'box',
        bounds: rawBounds,
        handle,
        preserveAspect: event.modifiers.shift,
        fromCenter: event.modifiers.alt
      });
      if (!previewBox.flippedX && !previewBox.flippedY && previewBox.bounds.width > 0) {
        const snap = snapResize(previewBox.bounds, ctx.getElements(), undefined, {
          zoom: ctx.getViewport().zoom,
          handle,
          preserveAspect: event.modifiers.shift,
          fromCenter: event.modifiers.alt,
          minSize: 1,
          disabled: false,
          targets: snapTargets
        });
        resizeBounds = snap.bounds;
        if (showGuides) {
          ctx.setSnapGuides(snap.guides);
        }
      } else if (showGuides) {
        ctx.setSnapGuides([]);
      }
    } else if (showGuides) {
      ctx.setSnapGuides([]);
    }

    const resized = def.resize(
      target,
      {
        kind: 'box',
        bounds: resizeBounds,
        handle,
        preserveAspect: event.modifiers.shift,
        fromCenter: event.modifiers.alt
      },
      { measureText: ctx.measureText }
    );
    return pinResizedElementToFixedPoint(
      startBounds,
      handle,
      resizeBounds,
      resized,
      event.modifiers.alt
    );
  };

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      ctx.setDraftElements(draftsOf([computeResized(moveEvent, true)]));
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      ctx.setDraftElements(draftsOf([computeResized(latestEvent, true)]));
    },
    up(upEvent) {
      ctx.setDraftElements(undefined);
      ctx.setSnapGuides([]);
      if (upEvent.point.x === downEvent.point.x && upEvent.point.y === downEvent.point.y) {
        return;
      }
      const committed = roundElementCoords(computeResized(upEvent, false));
      ctx.commit(
        scene => replaceElementsInScene(scene, new Map([[target.id, committed]])),
        'Resize element'
      );
    },
    cancel() {
      ctx.setDraftElements(undefined);
      ctx.setSnapGuides([]);
    }
  };
}

interface MoveGestureClickState {
  initialSelection: readonly string[];
  initialEditingGroupId: string | undefined;
  clickSelectionIds: readonly string[];
  nextEditingGroupId: string | undefined;
  wasGroupSelected: boolean;
  subselect: boolean;
}

function createMoveGesture(
  ctx: EditorContext,
  downEvent: ScenePointerEvent,
  clickState: MoveGestureClickState,
  fallbackElements: ElementRegistry
): Gesture {
  const activeSelection = [...ctx.getSelection()];
  const movingIds = new Set(activeSelection);
  const boundLabels = collectBoundLabelElements(ctx.getElements(), movingIds);
  for (const label of boundLabels) {
    movingIds.add(label.id);
  }

  const orderedMovingElements: WhiteboardElement[] = [];
  const startElements = new Map<string, WhiteboardElement>();
  const primaryBoundsList: Bounds[] = [];
  const snapExcludeIds = collectSnapExcludeIds(ctx.getElements(), movingIds);

  for (const el of ctx.getElements()) {
    if (movingIds.has(el.id)) {
      orderedMovingElements.push(el);
      startElements.set(el.id, el);
      if (!isBoundLabelElement(el)) {
        primaryBoundsList.push(
          getElementBounds(el, resolveElementDef(ctx, el.type, fallbackElements))
        );
      }
    }
  }

  const startGroupBounds = unionBounds(primaryBoundsList);
  const moveSnapTargets = createSnapTargetsForContext(ctx, fallbackElements, snapExcludeIds);
  const altSnapTargets = createSnapTargetsForContext(ctx, fallbackElements);

  const draftsOf = createFollowerDrafts(ctx, fallbackElements);

  let duplication: RemapElementsResult | undefined;
  const getDuplication = (): RemapElementsResult => {
    if (!duplication) {
      duplication = remapAndOffsetElements(orderedMovingElements, {
        nextId: ctx.nextId,
        nextSeed: ctx.nextSeed,
        offset: { x: 0, y: 0 }
      });
    }
    return duplication;
  };

  let hasMoved = false;
  let latestEvent = downEvent;

  const computeSnappedDelta = (event: ScenePointerEvent, showGuides: boolean) => {
    const rawDx = event.point.x - downEvent.point.x;
    const rawDy = event.point.y - downEvent.point.y;
    if (!startGroupBounds) {
      if (showGuides) ctx.setSnapGuides([]);
      return { dx: rawDx, dy: rawDy };
    }
    const movedBounds = translateBounds(startGroupBounds, rawDx, rawDy);
    const snap = snapMove(movedBounds, ctx.getElements(), undefined, {
      zoom: ctx.getViewport().zoom,
      disabled: isPrimaryModifier(event.modifiers),
      targets: event.modifiers.alt ? altSnapTargets : moveSnapTargets
    });
    if (showGuides) {
      ctx.setSnapGuides(snap.guides);
    }
    return { dx: rawDx + snap.dx, dy: rawDy + snap.dy };
  };

  const buildMoveDrafts = (
    dx: number,
    dy: number,
    round: boolean
  ): Map<string, WhiteboardElement> => {
    const drafts = new Map<string, WhiteboardElement>();
    for (const [id, startEl] of startElements) {
      const translated = translateElement(startEl, dx, dy, round);
      drafts.set(id, unbindArrowIfTargetsNotMoved(translated, movingIds));
    }

    for (const el of ctx.getElements()) {
      if (movingIds.has(el.id) || !isArrowWithBindings(el)) continue;
      if (
        (el.startBinding && movingIds.has(el.startBinding.elementId)) ||
        (el.endBinding && movingIds.has(el.endBinding.elementId))
      ) {
        const arrowDef = resolveElementDef(ctx, el.type, fallbackElements);
        if (!arrowDef) continue;
        const updated = updateBoundArrowDraft(
          el,
          arrowDef,
          drafts,
          movingIds,
          ctx,
          fallbackElements
        );
        if (updated !== el) {
          drafts.set(el.id, round ? roundElementCoords(updated) : updated);
        }
      }
    }

    return drafts;
  };

  const buildDuplicatedElements = (
    dx: number,
    dy: number,
    round: boolean
  ): { elements: WhiteboardElement[]; primaryIds: string[] } => {
    const remapped = getDuplication();
    const moved = remapped.elements.map(el => {
      const translated = translateElement(el, dx, dy, round);
      return round ? roundElementCoords(translated) : translated;
    });
    return { elements: moved, primaryIds: remapped.primaryIds };
  };

  const applyDragState = (event: ScenePointerEvent): void => {
    const { dx, dy } = computeSnappedDelta(event, true);
    if (event.modifiers.alt) {
      ctx.setDraftElements(undefined);
      ctx.setPreviewElements(buildDuplicatedElements(dx, dy, false).elements);
    } else {
      ctx.setPreviewElements([]);
      ctx.setDraftElements(draftsOf([...buildMoveDrafts(dx, dy, false).values()]));
    }
  };

  return {
    move(moveEvent) {
      latestEvent = moveEvent;
      const dx = moveEvent.point.x - downEvent.point.x;
      const dy = moveEvent.point.y - downEvent.point.y;
      if (!hasMoved && dx === 0 && dy === 0) return;
      hasMoved = true;
      applyDragState(moveEvent);
    },
    modifiersChanged(modifiers) {
      latestEvent = { ...latestEvent, modifiers };
      if (!hasMoved) return;
      applyDragState(latestEvent);
    },
    up(upEvent) {
      ctx.setDraftElements(undefined);
      ctx.setPreviewElements([]);
      ctx.setSnapGuides([]);
      const rawDx = upEvent.point.x - downEvent.point.x;
      const rawDy = upEvent.point.y - downEvent.point.y;
      if (hasMoved || rawDx !== 0 || rawDy !== 0) {
        const { dx, dy } = computeSnappedDelta(upEvent, false);
        if (upEvent.modifiers.alt) {
          const dup = buildDuplicatedElements(dx, dy, true);
          ctx.commit(
            scene => ({ ...scene, elements: [...scene.elements, ...dup.elements] }),
            'Duplicate selection'
          );
          ctx.setSelection(dup.primaryIds);
          return;
        }
        const committed = buildMoveDrafts(dx, dy, true);
        ctx.commit(scene => replaceElementsInScene(scene, committed), 'Move selection');
        return;
      }

      if (clickState.subselect) {
        ctx.setSelection(clickState.clickSelectionIds);
        return;
      }
      if (downEvent.modifiers.shift && clickState.wasGroupSelected) {
        const dropSet = new Set(clickState.clickSelectionIds);
        ctx.setSelection(clickState.initialSelection.filter(id => !dropSet.has(id)));
      } else if (
        !downEvent.modifiers.shift &&
        clickState.wasGroupSelected &&
        clickState.initialSelection.length > clickState.clickSelectionIds.length
      ) {
        ctx.setSelection(clickState.clickSelectionIds);
        ctx.setEditingGroupId(clickState.nextEditingGroupId);
      }
    },
    cancel() {
      ctx.setDraftElements(undefined);
      ctx.setPreviewElements([]);
      ctx.setSnapGuides([]);
      ctx.setSelection(clickState.initialSelection);
      ctx.setEditingGroupId(clickState.initialEditingGroupId);
    }
  };
}

function createMarqueeGesture(
  ctx: EditorContext,
  downEvent: ScenePointerEvent,
  initialSelection: readonly string[],
  fallbackElements: ElementRegistry
): Gesture {
  const additive = downEvent.modifiers.shift;
  if (!additive) {
    ctx.setSelection([]);
  }

  return {
    move(moveEvent) {
      const marquee = normalizeBounds(
        downEvent.point.x,
        downEvent.point.y,
        moveEvent.point.x,
        moveEvent.point.y
      );
      ctx.setMarquee(marquee);

      const containedIds: string[] = [];
      for (const el of ctx.getElements()) {
        if (isBoundLabelElement(el)) continue;
        const def = resolveElementDef(ctx, el.type, fallbackElements);
        if (!def || !isBaseElement(el)) continue;
        if (boundsContainsBounds(marquee, def.bounds(el))) {
          containedIds.push(el.id);
        }
      }

      const expandedIds = expandSelectionToGroups(
        ctx.getElements(),
        containedIds,
        ctx.getEditingGroupId()
      );

      if (additive) {
        const merged = new Set(initialSelection);
        for (const id of expandedIds) merged.add(id);
        ctx.setSelection(Array.from(merged));
      } else {
        ctx.setSelection(expandedIds);
      }
    },
    modifiersChanged() {},
    up() {
      ctx.setMarquee(undefined);
    },
    cancel() {
      ctx.setMarquee(undefined);
      ctx.setSelection(initialSelection);
    }
  };
}

type SelectedHandleHit =
  | { kind: 'rotate'; frame: RotationFrame }
  | { kind: 'endpoint'; target: WhiteboardElement; def: ElementDefinition; handle: EndpointHandle }
  | { kind: 'interior'; target: WhiteboardElement; def: ElementDefinition; pointIndex: number }
  | { kind: 'middle'; target: WhiteboardElement; def: ElementDefinition; segmentIndex: number }
  | { kind: 'box'; target: WhiteboardElement; def: ElementDefinition; handle: BoxHandle };

function hitTestSelectedHandle(
  ctx: EditorContext,
  point: { x: number; y: number },
  fallbackElements: ElementRegistry
): SelectedHandleHit | undefined {
  const selected = ctx.getSelectedElements();
  if (selected.length === 0) return undefined;
  const lookup = createContextElementLookup(ctx, fallbackElements);
  const zoom = ctx.getViewport().zoom;

  if (canRotateSelection(selected, lookup)) {
    const frame = ctx.getRotationFrame?.() ?? getSelectionRotationFrame(selected, lookup);
    if (frame && hitTestRotationHandle(frame.bounds, point, zoom, frame.angle)) {
      return { kind: 'rotate', frame };
    }
  }

  if (selected.length !== 1) return undefined;
  const target = selected[0];
  const def = resolveElementDef(ctx, target.type, fallbackElements);
  if (!def || !isBaseElement(target)) return undefined;

  if (def.capabilities.handles === 'endpoints') {
    const handle = hitTestEndpointHandle(target, def, point, zoom);
    if (handle) return { kind: 'endpoint', target, def, handle };
    const pointIndex = hitTestInteriorHandle(target, def, point, zoom);
    if (pointIndex !== undefined) return { kind: 'interior', target, def, pointIndex };
    const segmentIndex = hitTestMiddleHandle(target, def, point, zoom);
    if (segmentIndex !== undefined) {
      return { kind: 'middle', target, def, segmentIndex };
    }
    return undefined;
  }
  const unrotatedBox: Bounds = {
    x: target.x,
    y: target.y,
    width: target.width,
    height: target.height
  };
  const handle = hitTestBoxHandle(unrotatedBox, point, zoom, target.angle);
  return handle ? { kind: 'box', target, def, handle } : undefined;
}

/**
 * Create the Select tool supporting click, Shift-click, Ctrl/Cmd+click subselect, groups,
 * marquee (contained + group expansion), move with snapping & Alt+drag duplicate,
 * handle/endpoint resize & rotation with snapping & arrow binding, double-click group enter/text edit,
 * and Escape group exit/selection clear.
 */
export function createSelectTool(options: SelectToolOptions = {}): ToolDefinition {
  const fallbackElements = options.elements ?? elementRegistry;

  return {
    id: 'select',
    label: 'Select',
    shortcuts: ['v'],
    sticky: true,
    allowInViewMode: false,

    getCursor(event: ScenePointerEvent, ctx: EditorContext): string {
      if (ctx.mode === 'view') return 'default';
      if (ctx.getRotationFrame?.() !== undefined) return 'grabbing';
      const handleHit = hitTestSelectedHandle(ctx, event.point, fallbackElements);
      if (handleHit) {
        if (handleHit.kind === 'rotate') return 'grab';
        return handleHit.kind === 'box'
          ? getBoxHandleCursor(handleHit.handle, handleHit.target.angle)
          : 'crosshair';
      }

      const hit = findTopmostHitElement(
        ctx,
        event.point,
        fallbackElements,
        SELECT_HIT_TOLERANCE_PX
      );
      return hit ? 'move' : 'default';
    },

    onPointerMove(event: ScenePointerEvent, ctx: EditorContext) {
      if (ctx.mode === 'view') {
        ctx.setHoveredElementId(undefined);
        return;
      }
      const hit = findTopmostHitElement(
        ctx,
        event.point,
        fallbackElements,
        SELECT_HIT_TOLERANCE_PX
      );
      ctx.setHoveredElementId(hit?.id);
    },

    onPointerDown(event: ScenePointerEvent, ctx: EditorContext): Gesture | null {
      if (ctx.mode === 'view' || event.button !== 'primary') return null;

      const handleHit = hitTestSelectedHandle(ctx, event.point, fallbackElements);
      if (handleHit) {
        switch (handleHit.kind) {
          case 'rotate':
            return createRotateGesture(ctx, handleHit.frame, event, fallbackElements);
          case 'endpoint':
            return createEndpointResizeGesture(
              ctx,
              handleHit.target,
              handleHit.def,
              handleHit.handle,
              event,
              fallbackElements
            );
          case 'interior':
            return createInteriorPointGesture(
              ctx,
              handleHit.target,
              handleHit.pointIndex,
              event,
              fallbackElements
            );
          case 'middle':
            return createMiddleBendGesture(
              ctx,
              handleHit.target,
              handleHit.segmentIndex,
              event,
              fallbackElements
            );
          case 'box':
            return createBoxResizeGesture(
              ctx,
              handleHit.target,
              handleHit.def,
              handleHit.handle,
              event,
              fallbackElements
            );
        }
      }

      const initialSelection = [...ctx.getSelection()];
      const initialEditingGroupId = ctx.getEditingGroupId();
      const hit = findTopmostHitElement(
        ctx,
        event.point,
        fallbackElements,
        SELECT_HIT_TOLERANCE_PX
      );

      if (hit) {
        const subselect = isPrimaryModifier(event.modifiers);
        const groupResult = selectByGroup(ctx.getElements(), hit.id, {
          editingGroupId: initialEditingGroupId,
          subselect
        });
        const initialSet = new Set(initialSelection);
        const wasGroupSelected =
          groupResult.selectedIds.length > 0 &&
          groupResult.selectedIds.every(id => initialSet.has(id));

        if (subselect) {
          ctx.setSelection(groupResult.selectedIds);
        } else if (event.modifiers.shift) {
          ctx.setEditingGroupId(groupResult.editingGroupId);
          if (!wasGroupSelected) {
            const merged = new Set(initialSelection);
            for (const id of groupResult.selectedIds) merged.add(id);
            ctx.setSelection(Array.from(merged));
          }
        } else if (!wasGroupSelected) {
          ctx.setEditingGroupId(groupResult.editingGroupId);
          ctx.setSelection(groupResult.selectedIds);
        }

        return createMoveGesture(
          ctx,
          event,
          {
            initialSelection,
            initialEditingGroupId,
            clickSelectionIds: groupResult.selectedIds,
            nextEditingGroupId: groupResult.editingGroupId,
            wasGroupSelected,
            subselect
          },
          fallbackElements
        );
      }

      if (initialEditingGroupId !== undefined && !event.modifiers.shift) {
        ctx.setEditingGroupId(undefined);
      }
      return createMarqueeGesture(ctx, event, initialSelection, fallbackElements);
    },

    onDoubleClick(event: ScenePointerEvent, ctx: EditorContext) {
      if (ctx.mode === 'view' || event.button !== 'primary') return;
      const tolerance = SELECT_HIT_TOLERANCE_PX / ctx.getViewport().zoom;
      const hit = findTextTarget(ctx, event.point, tolerance, fallbackElements);
      if (hit) {
        const entered = enterGroup(ctx.getElements(), hit.id, ctx.getEditingGroupId());
        if (entered.entered) {
          ctx.setEditingGroupId(entered.editingGroupId);
          ctx.setSelection(entered.selectedIds);
          return;
        }
        beginTextEditForElement(hit, ctx, fallbackElements);
        return;
      }

      if (ctx.getEditingGroupId() !== undefined) {
        ctx.setEditingGroupId(undefined);
      }
      beginStandaloneTextEdit({ point: event.point, autoResize: true }, ctx, fallbackElements);
    },

    onKeyDown(key: KeyInput, ctx: EditorContext): boolean {
      if (key.key === 'Escape') {
        const editingGroupId = ctx.getEditingGroupId();
        if (editingGroupId !== undefined) {
          const parentGroupId = exitGroup(ctx.getElements(), editingGroupId);
          ctx.setEditingGroupId(parentGroupId);
          const currentSelection = ctx.getSelection();
          if (currentSelection.length > 0) {
            ctx.setSelection(
              expandSelectionToGroups(ctx.getElements(), currentSelection, parentGroupId)
            );
          }
          return true;
        }
        if (ctx.getSelection().length > 0) {
          ctx.setSelection([]);
          return true;
        }
        return false;
      }

      if (
        key.key === 'Enter' &&
        !key.modifiers.ctrl &&
        !key.modifiers.meta &&
        !key.modifiers.alt &&
        !key.modifiers.shift
      ) {
        const selected = ctx.getSelectedElements();
        if (selected.length === 1) {
          return beginTextEditForElement(selected[0], ctx, fallbackElements);
        }
      }

      return false;
    },

    onDeactivate(ctx: EditorContext) {
      ctx.setHoveredElementId(undefined);
      ctx.setSnapGuides([]);
      ctx.setBindingHighlight(undefined);
    }
  };
}
