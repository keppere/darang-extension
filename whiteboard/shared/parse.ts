import { errorMessage } from '@shared/utils/errors';
import {
  ARROWHEADS,
  BINDING_AXES,
  BINDING_MODES,
  CORNER_STYLES,
  FILL_STYLES,
  LINEAR_PATH_TYPES,
  ROUGHNESS_LEVELS,
  STROKE_STYLES,
  TEXT_ALIGNS,
  TEXT_FONTS,
  TEXT_VERTICAL_ALIGNS,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  isFillColorId,
  isKnownElementType,
  isStrokeColorId,
  type ArrowElement,
  type BaseElement,
  type BindingAxis,
  type DiamondElement,
  type DrawElement,
  type ElementBinding,
  type ElementStyle,
  type EllipseElement,
  type KnownElementType,
  type LineElement,
  type LinearPathType,
  type PointTuple,
  type RectangleElement,
  type TextElement,
  type TriangleElement,
  type UnknownElement,
  type WhiteboardElement,
  type WhiteboardScene
} from './format';

/** Security and resource limits enforced when validating untrusted whiteboard JSON. */
export const WHITEBOARD_LIMITS = {
  maxInputLength: 10_000_000,
  maxElements: 10_000,
  maxPointsPerElement: 50_000,
  maxTextLength: 100_000,
  maxGroupIdsPerElement: 64,
  maxIdLength: 256,
  maxUnknownNestingDepth: 16,
  maxUnknownKeys: 200,
  maxUnknownArrayLength: 50_000
} as const;

export const FORBIDDEN_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype'
]);

export type ParseSceneResult =
  | { kind: 'ok'; scene: WhiteboardScene }
  | { kind: 'readonly'; scene: WhiteboardScene; version: number }
  | { kind: 'error'; error: string };

type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

const SCENE_KNOWN_KEYS = new Set(['type', 'version', 'elements']);
const BASE_ELEMENT_KEYS = new Set([
  'id',
  'type',
  'x',
  'y',
  'width',
  'height',
  'angle',
  'seed',
  'groupIds',
  'style'
]);
const STYLE_KNOWN_KEYS = new Set([
  'stroke',
  'fill',
  'fillStyle',
  'strokeWidth',
  'strokeStyle',
  'roughness',
  'corners'
]);
const BINDING_KNOWN_KEYS = new Set(['elementId', 'anchor', 'mode', 'axis']);
const LINE_KNOWN_KEYS = new Set([...BASE_ELEMENT_KEYS, 'points', 'pathType']);
const ARROW_KNOWN_KEYS = new Set([
  ...BASE_ELEMENT_KEYS,
  'points',
  'startBinding',
  'endBinding',
  'startHead',
  'endHead',
  'pathType'
]);
const DRAW_KNOWN_KEYS = new Set([...BASE_ELEMENT_KEYS, 'points', 'pressures']);
const TEXT_KNOWN_KEYS = new Set([
  ...BASE_ELEMENT_KEYS,
  'text',
  'font',
  'fontSize',
  'lineHeight',
  'align',
  'verticalAlign',
  'autoResize',
  'containerId',
  'labelPosition'
]);

function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value };
}

function fail<T>(error: string): ValidationResult<T> {
  return { ok: false, error };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isValidId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= WHITEBOARD_LIMITS.maxIdLength
  );
}

function isInUnion<T extends string | number>(value: unknown, allowed: readonly T[]): value is T {
  return (allowed as readonly unknown[]).includes(value);
}

function defineSafeProperty(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

function sanitizeUnknownValue(value: unknown, depth: number): ValidationResult<unknown> {
  if (depth > WHITEBOARD_LIMITS.maxUnknownNestingDepth) {
    return fail('Unknown data exceeds maximum nesting depth');
  }
  if (value === null || typeof value === 'boolean') {
    return ok(value);
  }
  if (typeof value === 'string') {
    if (value.length > WHITEBOARD_LIMITS.maxTextLength) {
      return fail('Unknown string exceeds maximum length');
    }
    return ok(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return fail('Unknown numeric value must be finite');
    }
    return ok(value);
  }
  if (Array.isArray(value)) {
    if (value.length > WHITEBOARD_LIMITS.maxUnknownArrayLength) {
      return fail('Unknown array exceeds maximum length');
    }
    const items: unknown[] = [];
    for (let i = 0; i < value.length; i += 1) {
      if (!(i in value) || value[i] === undefined) {
        return fail('Unknown array must not contain undefined or sparse entries');
      }
      const itemResult = sanitizeUnknownValue(value[i], depth + 1);
      if (!itemResult.ok) return itemResult;
      items.push(itemResult.value);
    }
    return ok(items);
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    if (keys.length > WHITEBOARD_LIMITS.maxUnknownKeys) {
      return fail('Unknown object exceeds maximum key count');
    }
    const sanitized: Record<string, unknown> = {};
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
      const entry = value[key];
      if (entry === undefined) continue;
      const entryResult = sanitizeUnknownValue(entry, depth + 1);
      if (!entryResult.ok) return entryResult;
      defineSafeProperty(sanitized, key, entryResult.value);
    }
    return ok(sanitized);
  }
  return fail('Unsupported non-JSON value inside unknown data');
}

function collectUnknownFields(
  source: Record<string, unknown>,
  knownKeys: ReadonlySet<string>,
  depth = 1
): ValidationResult<Record<string, unknown>> {
  const keys = Object.keys(source);
  if (keys.length > WHITEBOARD_LIMITS.maxUnknownKeys) {
    return fail('Object exceeds maximum key count');
  }
  const extra: Record<string, unknown> = {};
  for (const key of keys) {
    if (knownKeys.has(key) || FORBIDDEN_PROTOTYPE_KEYS.has(key)) continue;
    const rawValue = source[key];
    if (rawValue === undefined) continue;
    const sanitized = sanitizeUnknownValue(rawValue, depth);
    if (!sanitized.ok) return sanitized;
    defineSafeProperty(extra, key, sanitized.value);
  }
  return ok(extra);
}

function validateStyle(raw: unknown): ValidationResult<ElementStyle> {
  if (!isPlainObject(raw)) return fail('style must be an object');
  if (!isStrokeColorId(raw.stroke)) return fail('style.stroke is invalid');
  if (!isFillColorId(raw.fill)) return fail('style.fill is invalid');
  if (!isInUnion(raw.fillStyle, FILL_STYLES)) return fail('style.fillStyle is invalid');
  if (!isFiniteNumber(raw.strokeWidth) || raw.strokeWidth <= 0) {
    return fail('style.strokeWidth must be a positive finite number');
  }
  if (!isInUnion(raw.strokeStyle, STROKE_STYLES)) return fail('style.strokeStyle is invalid');
  if (!isInUnion(raw.roughness, ROUGHNESS_LEVELS)) return fail('style.roughness is invalid');
  if (!isInUnion(raw.corners, CORNER_STYLES)) return fail('style.corners is invalid');

  const extra = collectUnknownFields(raw, STYLE_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    stroke: raw.stroke,
    fill: raw.fill,
    fillStyle: raw.fillStyle,
    strokeWidth: raw.strokeWidth,
    strokeStyle: raw.strokeStyle,
    roughness: raw.roughness,
    corners: raw.corners
  });
}

function validateGroupIds(raw: unknown): ValidationResult<string[]> {
  if (!Array.isArray(raw)) return fail('groupIds must be an array');
  if (raw.length > WHITEBOARD_LIMITS.maxGroupIdsPerElement) {
    return fail('groupIds exceeds maximum nesting count');
  }
  const groupIds: string[] = [];
  for (const id of raw) {
    if (!isValidId(id)) return fail('groupIds contains an invalid id');
    groupIds.push(id);
  }
  return ok(groupIds);
}

function validateBaseElement(raw: Record<string, unknown>): ValidationResult<BaseElement> {
  if (!isValidId(raw.id)) return fail('element.id is invalid');
  if (!isValidId(raw.type)) return fail('element.type is invalid');
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
    return fail('element position must be finite');
  }
  if (!isNonNegativeFiniteNumber(raw.width) || !isNonNegativeFiniteNumber(raw.height)) {
    return fail('element width and height must be non-negative finite numbers');
  }
  if (!isFiniteNumber(raw.angle)) return fail('element.angle must be finite');
  if (!isFiniteNumber(raw.seed)) return fail('element.seed must be finite');

  const groupIdsResult = validateGroupIds(raw.groupIds);
  if (!groupIdsResult.ok) return groupIdsResult;

  const styleResult = validateStyle(raw.style);
  if (!styleResult.ok) return styleResult;

  return ok({
    id: raw.id,
    type: raw.type,
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    angle: raw.angle,
    seed: raw.seed,
    groupIds: groupIdsResult.value,
    style: styleResult.value
  });
}

function validatePointTuple(raw: unknown, requireUnitRange: boolean): ValidationResult<PointTuple> {
  if (!Array.isArray(raw) || raw.length !== 2) return fail('point must be a [x, y] tuple');
  const [x, y] = raw;
  if (!isFiniteNumber(x) || !isFiniteNumber(y)) return fail('point coordinates must be finite');
  if (requireUnitRange && (x < 0 || x > 1 || y < 0 || y > 1)) {
    return fail('anchor coordinates must be between 0 and 1');
  }
  return ok([x, y]);
}

function validatePoints(raw: unknown, minPoints: number): ValidationResult<PointTuple[]> {
  if (!Array.isArray(raw)) return fail('points must be an array');
  if (raw.length < minPoints) return fail(`points must have at least ${minPoints} entries`);
  if (raw.length > WHITEBOARD_LIMITS.maxPointsPerElement) {
    return fail('points exceeds maximum point count');
  }
  const points: PointTuple[] = [];
  for (const item of raw) {
    const pt = validatePointTuple(item, false);
    if (!pt.ok) return pt;
    points.push(pt.value);
  }
  return ok(points);
}

function validateBinding(raw: unknown): ValidationResult<ElementBinding> {
  if (!isPlainObject(raw)) return fail('binding must be an object');
  if (!isValidId(raw.elementId)) return fail('binding.elementId is invalid');
  const anchorResult = validatePointTuple(raw.anchor, true);
  if (!anchorResult.ok) return anchorResult;
  if (!isInUnion(raw.mode, BINDING_MODES)) return fail('binding.mode is invalid');

  let axis: BindingAxis | undefined;
  if (raw.axis !== undefined) {
    if (!isInUnion(raw.axis, BINDING_AXES)) return fail('binding.axis is invalid');
    axis = raw.axis;
  }

  const extra = collectUnknownFields(raw, BINDING_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    elementId: raw.elementId,
    anchor: anchorResult.value,
    mode: raw.mode,
    ...(axis !== undefined ? { axis } : {})
  });
}

function validateSimpleShape<TType extends 'rectangle' | 'diamond' | 'ellipse' | 'triangle'>(
  raw: Record<string, unknown>,
  expectedType: TType
): ValidationResult<BaseElement & { type: TType }> {
  const baseResult = validateBaseElement(raw);
  if (!baseResult.ok) return baseResult;
  if (baseResult.value.type !== expectedType) {
    return fail(`expected element type "${expectedType}"`);
  }
  const extra = collectUnknownFields(raw, BASE_ELEMENT_KEYS);
  if (!extra.ok) return extra;
  return ok({ ...extra.value, ...baseResult.value, type: expectedType });
}

function validatePathType(raw: unknown): ValidationResult<LinearPathType | undefined> {
  if (raw === undefined) return ok(undefined);
  return isInUnion(raw, LINEAR_PATH_TYPES) ? ok(raw) : fail('pathType is invalid');
}

function validateLineElement(raw: Record<string, unknown>): ValidationResult<LineElement> {
  const baseResult = validateBaseElement(raw);
  if (!baseResult.ok) return baseResult;
  if (baseResult.value.type !== 'line') return fail('expected element type "line"');
  const pointsResult = validatePoints(raw.points, 2);
  if (!pointsResult.ok) return pointsResult;
  const pathType = validatePathType(raw.pathType);
  if (!pathType.ok) return pathType;

  const extra = collectUnknownFields(raw, LINE_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    ...baseResult.value,
    type: 'line',
    points: pointsResult.value,
    ...(pathType.value !== undefined ? { pathType: pathType.value } : {})
  });
}

function validateArrowElement(raw: Record<string, unknown>): ValidationResult<ArrowElement> {
  const baseResult = validateBaseElement(raw);
  if (!baseResult.ok) return baseResult;
  if (baseResult.value.type !== 'arrow') return fail('expected element type "arrow"');
  const pointsResult = validatePoints(raw.points, 2);
  if (!pointsResult.ok) return pointsResult;
  if (!isInUnion(raw.startHead, ARROWHEADS)) return fail('arrow.startHead is invalid');
  if (!isInUnion(raw.endHead, ARROWHEADS)) return fail('arrow.endHead is invalid');

  let startBinding: ElementBinding | undefined;
  if (raw.startBinding !== undefined) {
    const res = validateBinding(raw.startBinding);
    if (!res.ok) return res;
    startBinding = res.value;
  }
  let endBinding: ElementBinding | undefined;
  if (raw.endBinding !== undefined) {
    const res = validateBinding(raw.endBinding);
    if (!res.ok) return res;
    endBinding = res.value;
  }

  const pathType = validatePathType(raw.pathType);
  if (!pathType.ok) return pathType;

  const extra = collectUnknownFields(raw, ARROW_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    ...baseResult.value,
    type: 'arrow',
    points: pointsResult.value,
    startHead: raw.startHead,
    endHead: raw.endHead,
    ...(pathType.value !== undefined ? { pathType: pathType.value } : {}),
    ...(startBinding !== undefined ? { startBinding } : {}),
    ...(endBinding !== undefined ? { endBinding } : {})
  });
}

function validateDrawElement(raw: Record<string, unknown>): ValidationResult<DrawElement> {
  const baseResult = validateBaseElement(raw);
  if (!baseResult.ok) return baseResult;
  if (baseResult.value.type !== 'draw') return fail('expected element type "draw"');
  const pointsResult = validatePoints(raw.points, 1);
  if (!pointsResult.ok) return pointsResult;

  let pressures: number[] | undefined;
  if (raw.pressures !== undefined) {
    if (!Array.isArray(raw.pressures)) return fail('draw.pressures must be an array');
    if (raw.pressures.length !== pointsResult.value.length) {
      return fail('draw.pressures length must match draw.points length');
    }
    pressures = [];
    for (const p of raw.pressures) {
      if (!isNonNegativeFiniteNumber(p)) {
        return fail('draw.pressures values must be non-negative finite numbers');
      }
      pressures.push(p);
    }
  }

  const extra = collectUnknownFields(raw, DRAW_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    ...baseResult.value,
    type: 'draw',
    points: pointsResult.value,
    ...(pressures !== undefined ? { pressures } : {})
  });
}

function validateTextElement(raw: Record<string, unknown>): ValidationResult<TextElement> {
  const baseResult = validateBaseElement(raw);
  if (!baseResult.ok) return baseResult;
  if (baseResult.value.type !== 'text') return fail('expected element type "text"');
  if (typeof raw.text !== 'string') return fail('text.text must be a string');
  if (raw.text.length > WHITEBOARD_LIMITS.maxTextLength) {
    return fail('text.text exceeds maximum length');
  }
  if (!isInUnion(raw.font, TEXT_FONTS)) return fail('text.font is invalid');
  if (!isFiniteNumber(raw.fontSize) || raw.fontSize <= 0) {
    return fail('text.fontSize must be a positive finite number');
  }
  if (!isFiniteNumber(raw.lineHeight) || raw.lineHeight <= 0) {
    return fail('text.lineHeight must be a positive finite number');
  }
  if (!isInUnion(raw.align, TEXT_ALIGNS)) return fail('text.align is invalid');
  if (!isInUnion(raw.verticalAlign, TEXT_VERTICAL_ALIGNS)) {
    return fail('text.verticalAlign is invalid');
  }
  if (typeof raw.autoResize !== 'boolean') return fail('text.autoResize must be a boolean');

  if (raw.containerId !== undefined && !isValidId(raw.containerId)) {
    return fail('text.containerId is invalid');
  }
  if (
    raw.labelPosition !== undefined &&
    (!isFiniteNumber(raw.labelPosition) || raw.labelPosition < 0 || raw.labelPosition > 1)
  ) {
    return fail('text.labelPosition must be a finite number between 0 and 1');
  }

  const extra = collectUnknownFields(raw, TEXT_KNOWN_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    ...baseResult.value,
    type: 'text',
    text: raw.text,
    font: raw.font,
    fontSize: raw.fontSize,
    lineHeight: raw.lineHeight,
    align: raw.align,
    verticalAlign: raw.verticalAlign,
    autoResize: raw.autoResize,
    ...(raw.containerId !== undefined ? { containerId: raw.containerId } : {}),
    ...(raw.labelPosition !== undefined ? { labelPosition: raw.labelPosition } : {})
  });
}

function validateKnownElementByType(
  raw: Record<string, unknown>,
  elementType: KnownElementType
): ValidationResult<WhiteboardElement> {
  switch (elementType) {
    case 'rectangle':
      return validateSimpleShape(raw, 'rectangle');
    case 'diamond':
      return validateSimpleShape(raw, 'diamond');
    case 'ellipse':
      return validateSimpleShape(raw, 'ellipse');
    case 'triangle':
      return validateSimpleShape(raw, 'triangle');
    case 'line':
      return validateLineElement(raw);
    case 'arrow':
      return validateArrowElement(raw);
    case 'draw':
      return validateDrawElement(raw);
    case 'text':
      return validateTextElement(raw);
    default: {
      const exhaustive: never = elementType;
      return fail(`unsupported element type: ${String(exhaustive)}`);
    }
  }
}

function validateUnknownElement(raw: Record<string, unknown>): ValidationResult<UnknownElement> {
  if (!isValidId(raw.id)) return fail('unknown element.id is invalid');
  if (!isValidId(raw.type)) return fail('unknown element.type is invalid');
  if (!isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
    return fail('unknown element position must be finite');
  }
  if (!isNonNegativeFiniteNumber(raw.width) || !isNonNegativeFiniteNumber(raw.height)) {
    return fail('unknown element width and height must be non-negative finite numbers');
  }

  let angle: number | undefined;
  if (raw.angle !== undefined) {
    if (!isFiniteNumber(raw.angle)) return fail('unknown element.angle must be finite');
    angle = raw.angle;
  }

  let seed: number | undefined;
  if (raw.seed !== undefined) {
    if (!isFiniteNumber(raw.seed)) return fail('unknown element.seed must be finite');
    seed = raw.seed;
  }

  let groupIds: string[] | undefined;
  if (raw.groupIds !== undefined) {
    const groupIdsResult = validateGroupIds(raw.groupIds);
    if (!groupIdsResult.ok) return groupIdsResult;
    groupIds = groupIdsResult.value;
  }

  // Higher-version unknown elements may introduce new style fields or enum values; preserve safely.
  let styleRecord: Record<string, unknown> | undefined;
  if (raw.style !== undefined) {
    const styleSanitized = sanitizeUnknownValue(raw.style, 1);
    if (!styleSanitized.ok) return styleSanitized;
    if (!isPlainObject(styleSanitized.value)) {
      return fail('unknown element.style must be an object');
    }
    styleRecord = styleSanitized.value;
  }

  const extra = collectUnknownFields(raw, BASE_ELEMENT_KEYS);
  if (!extra.ok) return extra;

  return ok({
    ...extra.value,
    id: raw.id,
    type: raw.type,
    x: raw.x,
    y: raw.y,
    width: raw.width,
    height: raw.height,
    ...(angle !== undefined ? { angle } : {}),
    ...(seed !== undefined ? { seed } : {}),
    ...(groupIds !== undefined ? { groupIds } : {}),
    ...(styleRecord !== undefined ? { style: styleRecord } : {})
  });
}

function validateElementForVersion(
  raw: unknown,
  version: number
): ValidationResult<WhiteboardElement> {
  if (!isPlainObject(raw)) return fail('element must be an object');
  if (!isValidId(raw.type)) return fail('element.type is invalid');

  if (isKnownElementType(raw.type)) {
    const knownResult = validateKnownElementByType(raw, raw.type);
    if (knownResult.ok) return knownResult;
    // Higher-version boards open read-only and may extend known element schemas; keep whole as unknown if valid base box.
    if (version > WHITEBOARD_FORMAT_VERSION) {
      return validateUnknownElement(raw);
    }
    return knownResult;
  }

  return validateUnknownElement(raw);
}

/** Validate and sanitise one element from untrusted input, preserving unknown fields. */
export function parseElement(raw: unknown): WhiteboardElement | null {
  const result = validateElementForVersion(raw, WHITEBOARD_FORMAT_VERSION);
  return result.ok ? result.value : null;
}

export function parseRectangleElement(raw: unknown): RectangleElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateSimpleShape(raw, 'rectangle');
  return result.ok ? result.value : null;
}

export function parseDiamondElement(raw: unknown): DiamondElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateSimpleShape(raw, 'diamond');
  return result.ok ? result.value : null;
}

export function parseEllipseElement(raw: unknown): EllipseElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateSimpleShape(raw, 'ellipse');
  return result.ok ? result.value : null;
}

export function parseTriangleElement(raw: unknown): TriangleElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateSimpleShape(raw, 'triangle');
  return result.ok ? result.value : null;
}

export function parseLineElement(raw: unknown): LineElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateLineElement(raw);
  return result.ok ? result.value : null;
}

export function parseArrowElement(raw: unknown): ArrowElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateArrowElement(raw);
  return result.ok ? result.value : null;
}

export function parseDrawElement(raw: unknown): DrawElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateDrawElement(raw);
  return result.ok ? result.value : null;
}

export function parseTextElement(raw: unknown): TextElement | null {
  if (!isPlainObject(raw)) return null;
  const result = validateTextElement(raw);
  return result.ok ? result.value : null;
}

/**
 * Validate an already-parsed JSON value as a whiteboard scene.
 * Preserves unknown fields and unknown element types while dropping prototype keys.
 */
export function parseSceneValue(raw: unknown): ParseSceneResult {
  if (!isPlainObject(raw)) {
    return { kind: 'error', error: 'Whiteboard scene must be a JSON object' };
  }
  if (raw.type !== WHITEBOARD_SCENE_TYPE) {
    return { kind: 'error', error: 'Not a darang-whiteboard document' };
  }
  if (
    typeof raw.version !== 'number' ||
    !Number.isInteger(raw.version) ||
    raw.version < WHITEBOARD_FORMAT_VERSION
  ) {
    return { kind: 'error', error: 'Whiteboard version is invalid or unsupported' };
  }
  if (!Array.isArray(raw.elements)) {
    return { kind: 'error', error: 'Whiteboard elements must be an array' };
  }
  if (raw.elements.length > WHITEBOARD_LIMITS.maxElements) {
    return {
      kind: 'error',
      error: `Whiteboard exceeds maximum element count (${WHITEBOARD_LIMITS.maxElements})`
    };
  }

  const elements: WhiteboardElement[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < raw.elements.length; i += 1) {
    const elResult = validateElementForVersion(raw.elements[i], raw.version);
    if (!elResult.ok) {
      return { kind: 'error', error: `Invalid element at index ${i}: ${elResult.error}` };
    }
    if (seenIds.has(elResult.value.id)) {
      return { kind: 'error', error: `Duplicate element id "${elResult.value.id}"` };
    }
    seenIds.add(elResult.value.id);
    elements.push(elResult.value);
  }

  const extra = collectUnknownFields(raw, SCENE_KNOWN_KEYS);
  if (!extra.ok) {
    return { kind: 'error', error: extra.error };
  }

  const scene: WhiteboardScene = {
    ...extra.value,
    type: WHITEBOARD_SCENE_TYPE,
    version: raw.version,
    elements
  };

  if (raw.version > WHITEBOARD_FORMAT_VERSION) {
    return { kind: 'readonly', scene, version: raw.version };
  }
  return { kind: 'ok', scene };
}

/** Parse and validate untrusted JSON text into a whiteboard scene result. */
export function parseScene(json: string): ParseSceneResult {
  if (typeof json !== 'string') {
    return { kind: 'error', error: 'Whiteboard content must be a JSON string' };
  }
  if (json.length > WHITEBOARD_LIMITS.maxInputLength) {
    return { kind: 'error', error: 'Whiteboard content exceeds maximum allowed size' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    return { kind: 'error', error: `Unreadable whiteboard JSON: ${errorMessage(err)}` };
  }
  return parseSceneValue(parsed);
}

/** Serialise a whiteboard scene to JSON without altering element values or unknown fields. */
export function serializeScene(scene: WhiteboardScene): string {
  return JSON.stringify(scene);
}
