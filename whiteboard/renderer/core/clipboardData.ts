import { isRecord } from '@shared/utils/guards';
import {
  DEFAULT_ELEMENT_STYLE,
  WHITEBOARD_FORMAT_VERSION,
  WHITEBOARD_SCENE_TYPE,
  type ArrowElement,
  type ElementBinding,
  type ElementStyle,
  type TextAlign,
  type TextElement,
  type TextFont,
  type TextVerticalAlign,
  type WhiteboardElement
} from '@ext/whiteboard/shared/format';
import { parseSceneValue } from '@ext/whiteboard/shared/parse';
import type { CreateInput } from '@ext/whiteboard/renderer/elements/types';
import { clipboardLimitProblem, textLimitProblem } from './boardLimits';
import type { MeasureEnv } from './drawOps';
import type { Point } from './geometry';
import { measureAutoWidthText } from './textLayout';

export const WHITEBOARD_CLIPBOARD_TYPE = 'darang-whiteboard/clipboard' as const;
export const DEFAULT_PASTE_OFFSET: Point = { x: 20, y: 20 };

export interface WhiteboardClipboardPayload {
  type: typeof WHITEBOARD_CLIPBOARD_TYPE;
  version: number;
  elements: WhiteboardElement[];
}

export type ParsedClipboardResult =
  | { kind: 'empty' }
  | { kind: 'elements'; elements: WhiteboardElement[] }
  | { kind: 'text'; text: string }
  | { kind: 'error'; error: string };

export interface RemapElementsOptions {
  nextId: () => string;
  nextSeed?: () => number;
  offset?: Point;
}

export interface RemapElementsResult {
  elements: WhiteboardElement[];
  idMap: ReadonlyMap<string, string>;
  groupIdMap: ReadonlyMap<string, string>;
  primaryIds: string[];
}

export interface PlainTextInputOptions {
  id: string;
  position?: Point;
  centerAt?: Point;
  seed?: number;
  style?: Partial<ElementStyle>;
  font?: TextFont;
  fontSize?: number;
  lineHeight?: number;
  align?: TextAlign;
  verticalAlign?: TextVerticalAlign;
  maxWidth?: number;
  env?: MeasureEnv;
}

function isTextElement(element: WhiteboardElement): element is TextElement {
  return element.type === 'text';
}

function isArrowElement(element: WhiteboardElement): element is ArrowElement {
  return element.type === 'arrow';
}

function isPlainJsonObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function avoidNegativeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * Collect `selectedIds` along with their attached container labels, preserving
 * back-to-front scene order, and serialise them to a Darang JSON marker payload.
 */
export function serializeClipboardSelection(
  elements: readonly WhiteboardElement[],
  selectedIds: readonly string[]
): string {
  const selectedSet = new Set(selectedIds);
  const includedIds = new Set<string>(selectedSet);

  for (const el of elements) {
    if (isTextElement(el) && el.containerId !== undefined && selectedSet.has(el.containerId)) {
      includedIds.add(el.id);
    }
  }

  const ordered = elements.filter(el => includedIds.has(el.id));
  const payload: WhiteboardClipboardPayload = {
    type: WHITEBOARD_CLIPBOARD_TYPE,
    version: WHITEBOARD_FORMAT_VERSION,
    elements: ordered
  };
  return JSON.stringify(payload);
}

function toParsedClipboardResult(
  result: ReturnType<typeof parseSceneValue>
): ParsedClipboardResult {
  switch (result.kind) {
    case 'ok':
      return { kind: 'elements', elements: result.scene.elements };
    case 'readonly':
      return {
        kind: 'error',
        error: `Clipboard whiteboard content requires format version ${result.version} or newer`
      };
    case 'error':
      return { kind: 'error', error: result.error };
  }
}

function toPlainText(rawText: string): ParsedClipboardResult {
  const text = rawText.replace(/\r\n?/g, '\n');
  const error = textLimitProblem(text.length);
  return error ? { kind: 'error', error } : { kind: 'text', text };
}

/**
 * Parse untrusted clipboard text.
 * - If it carries the Darang whiteboard marker (`darang-whiteboard/clipboard` or `darang-whiteboard`),
 *   validates and sanitises all elements through `shared/whiteboard/parse`.
 * - Otherwise returns plain text for creating a text element (or `'empty'` for empty string).
 */
export function parseClipboardText(rawText: string): ParsedClipboardResult {
  if (typeof rawText !== 'string' || rawText.length === 0) {
    return { kind: 'empty' };
  }
  const sizeProblem = clipboardLimitProblem(rawText.length);
  if (sizeProblem) {
    return { kind: 'error', error: sizeProblem };
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return toPlainText(rawText);
    }

    if (isPlainJsonObject(parsed)) {
      if (parsed.type === WHITEBOARD_CLIPBOARD_TYPE) {
        const sceneCandidate = {
          type: WHITEBOARD_SCENE_TYPE,
          version: parsed.version,
          elements: parsed.elements
        };
        return toParsedClipboardResult(parseSceneValue(sceneCandidate));
      }

      if (parsed.type === WHITEBOARD_SCENE_TYPE) {
        return toParsedClipboardResult(parseSceneValue(parsed));
      }
    }
  }

  return toPlainText(rawText);
}

function remapBinding(
  binding: ElementBinding | undefined,
  idMap: ReadonlyMap<string, string>
): ElementBinding | undefined {
  if (!binding) return undefined;
  const remappedTargetId = idMap.get(binding.elementId);
  if (!remappedTargetId) return undefined;
  return {
    ...binding,
    elementId: remappedTargetId
  };
}

/**
 * Clone elements for paste or duplicate:
 * - assigns new element ids and remaps `groupIds` consistently
 * - remaps `containerId` inside the selection (clearing dangling `containerId`s)
 * - remaps arrow `startBinding`/`endBinding` inside the selection and drops bindings outside it
 * - offsets coordinates by `options.offset` (defaults to `{ x: 20, y: 20 }`)
 */
export function remapAndOffsetElements(
  elements: readonly WhiteboardElement[],
  options: RemapElementsOptions
): RemapElementsResult {
  const offset = options.offset ?? DEFAULT_PASTE_OFFSET;
  const idMap = new Map<string, string>();
  const groupMemberCounts = new Map<string, number>();

  for (const el of elements) {
    idMap.set(el.id, options.nextId());
  }

  for (const el of elements) {
    const isPairedLabel =
      isTextElement(el) && el.containerId !== undefined && idMap.has(el.containerId);
    if (isPairedLabel) continue;
    for (const gid of el.groupIds ?? []) {
      groupMemberCounts.set(gid, (groupMemberCounts.get(gid) ?? 0) + 1);
    }
  }

  const groupIdMap = new Map<string, string>();
  for (const [gid, count] of groupMemberCounts) {
    if (count >= 2) {
      groupIdMap.set(gid, options.nextId());
    }
  }

  const primaryIds: string[] = [];
  const remappedElements: WhiteboardElement[] = elements.map(el => {
    const nextId = idMap.get(el.id)!;
    const nextGroupIds =
      el.groupIds
        ?.map(gid => groupIdMap.get(gid))
        .filter((gid): gid is string => gid !== undefined) ?? undefined;

    const baseClone: WhiteboardElement = {
      ...el,
      id: nextId,
      x: avoidNegativeZero(el.x + offset.x),
      y: avoidNegativeZero(el.y + offset.y),
      ...(options.nextSeed !== undefined && el.seed !== undefined
        ? { seed: options.nextSeed() }
        : {}),
      ...(nextGroupIds !== undefined ? { groupIds: nextGroupIds } : {})
    };

    if (isTextElement(baseClone)) {
      const remappedContainer =
        baseClone.containerId !== undefined ? idMap.get(baseClone.containerId) : undefined;
      if (remappedContainer !== undefined) {
        baseClone.containerId = remappedContainer;
      } else {
        delete baseClone.containerId;
        delete baseClone.labelPosition;
        primaryIds.push(nextId);
      }
      return baseClone;
    }

    primaryIds.push(nextId);

    if (isArrowElement(baseClone)) {
      const nextStart = remapBinding(baseClone.startBinding, idMap);
      const nextEnd = remapBinding(baseClone.endBinding, idMap);
      if (nextStart !== undefined) {
        baseClone.startBinding = nextStart;
      } else {
        delete baseClone.startBinding;
      }
      if (nextEnd !== undefined) {
        baseClone.endBinding = nextEnd;
      } else {
        delete baseClone.endBinding;
      }
    }

    return baseClone;
  });

  return {
    elements: remappedElements,
    idMap,
    groupIdMap,
    primaryIds
  };
}

/**
 * Convert plain clipboard text into a `CreateInput` ready for the text element definition.
 * Measures dimensions when `options.env` is supplied and optionally centres on `options.centerAt`.
 */
export function createTextInputFromPlainText(
  rawText: string,
  options: PlainTextInputOptions
): CreateInput {
  const text = rawText.replace(/\r\n?/g, '\n');

  const font: TextFont = options.font ?? 'hand';
  const fontSize = options.fontSize ?? 20;
  const lineHeight = options.lineHeight ?? 1.25;
  const align: TextAlign = options.align ?? 'left';
  const verticalAlign: TextVerticalAlign = options.verticalAlign ?? 'top';

  let width = options.maxWidth;
  let height: number | undefined;
  let autoResize = options.maxWidth === undefined;
  if (options.env) {
    const { measureText } = options.env;
    const textInput = { text, font, fontSize, lineHeight };
    const { measured, wrapWidth } =
      options.maxWidth === undefined
        ? measureAutoWidthText(textInput, 0, measureText)
        : {
            measured: measureText({ ...textInput, maxWidth: options.maxWidth }),
            wrapWidth: options.maxWidth
          };
    autoResize = wrapWidth === undefined;
    width = wrapWidth ?? Math.max(1, measured.width);
    height = Math.max(fontSize * lineHeight, measured.height);
  }

  let x = options.position?.x ?? 0;
  let y = options.position?.y ?? 0;
  if (options.centerAt) {
    x = options.centerAt.x - (width ?? 0) / 2;
    y = options.centerAt.y - (height ?? fontSize * lineHeight) / 2;
  }

  return {
    id: options.id,
    x: avoidNegativeZero(x),
    y: avoidNegativeZero(y),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    style: options.style ? { ...DEFAULT_ELEMENT_STYLE, ...options.style } : undefined,
    text,
    font,
    fontSize,
    lineHeight,
    align,
    verticalAlign,
    autoResize
  };
}
