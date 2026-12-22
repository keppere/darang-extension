import type { LiteSchema } from '@shared/ai/jsonSchemaLite';
import type {
  ExtensionAIPromptTool,
  ExtensionActionSpec,
  ExtensionAiContribution
} from '@host/shared/ai';
import {
  ARROWHEADS,
  CORNER_STYLES,
  FILL_STYLES,
  KNOWN_ELEMENT_TYPES,
  LINEAR_PATH_TYPES,
  ROUGHNESS_LEVELS,
  STROKE_COLOR_IDS,
  STROKE_STYLES,
  TEXT_ALIGNS,
  TEXT_FONTS,
  TEXT_VERTICAL_ALIGNS,
  isFillColorId,
  isKnownElementType,
  isStrokeColorId,
  type Arrowhead,
  type ElementStyle,
  type KnownElementType,
  type LinearPathType,
  type PointTuple,
  type TextAlign,
  type TextFont,
  type TextVerticalAlign
} from '@ext/whiteboard/shared/format';

export type AIWhiteboardStyleInput = Partial<ElementStyle>;

export type WhiteboardZOrderOp = 'front' | 'back' | 'forward' | 'backward';

export interface AIWhiteboardElementInput {
  id?: string;
  type: KnownElementType;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  angle?: number;
  label?: string;
  text?: string;
  font?: TextFont;
  fontSize?: number;
  align?: TextAlign;
  verticalAlign?: TextVerticalAlign;
  points?: PointTuple[];
  pathType?: LinearPathType;
  startHead?: Arrowhead;
  endHead?: Arrowhead;
  startElementId?: string;
  endElementId?: string;
  startAnchor?: PointTuple;
  endAnchor?: PointTuple;
  labelPosition?: number;
  style?: AIWhiteboardStyleInput;
}

export interface AIWhiteboardElementUpdate {
  id: string;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  width?: number;
  height?: number;
  angle?: number;
  label?: string;
  text?: string;
  font?: TextFont;
  fontSize?: number;
  align?: TextAlign;
  verticalAlign?: TextVerticalAlign;
  points?: PointTuple[];
  pathType?: LinearPathType;
  startHead?: Arrowhead;
  endHead?: Arrowhead;
  startElementId?: string;
  endElementId?: string;
  startAnchor?: PointTuple;
  endAnchor?: PointTuple;
  labelPosition?: number;
  style?: AIWhiteboardStyleInput;
  zOrder?: WhiteboardZOrderOp;
}

export type WhiteboardAction =
  | {
      type: 'create_whiteboard';
      title: string;
      elements?: AIWhiteboardElementInput[];
    }
  | {
      type: 'add_whiteboard_elements';
      tabId?: string;
      elements: AIWhiteboardElementInput[];
    }
  | {
      type: 'update_whiteboard_elements';
      tabId?: string;
      updates: AIWhiteboardElementUpdate[];
    }
  | {
      type: 'delete_whiteboard_elements';
      tabId?: string;
      elementIds: string[];
    }
  | {
      type: 'group_whiteboard_elements';
      tabId?: string;
      elementIds: string[];
      action: 'group' | 'ungroup';
    }
  | {
      type: 'clear_whiteboard';
      tabId?: string;
    };

declare module '@shared/types/ai.types' {
  interface ExtensionAppActionMap {
    whiteboard: WhiteboardAction;
  }
}

const MAX_CHECK_PROBLEMS = 8;
const Z_ORDER_OPS: readonly WhiteboardZOrderOp[] = ['front', 'back', 'forward', 'backward'];

const str: LiteSchema = { type: 'string' };
const text: LiteSchema = { type: 'string', minLength: 1 };
const num: LiteSchema = { type: 'number' };
const obj = (properties: Record<string, LiteSchema>, required: string[] = []): LiteSchema => ({
  type: 'object',
  properties,
  required
});

const elementItemSchema = obj({ type: text, id: str, x: num, y: num, label: str }, ['type']);
const elementsArraySchema: LiteSchema = { type: 'array', items: elementItemSchema };
const updateItemSchema = obj({ id: text }, ['id']);
const idListSchema: LiteSchema = { type: 'array', minItems: 1, items: text };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isTuple(value: unknown): value is PointTuple {
  return (
    Array.isArray(value) && value.length === 2 && isFiniteNum(value[0]) && isFiniteNum(value[1])
  );
}

function pushProblem(out: string[], problem: string): void {
  if (out.length < MAX_CHECK_PROBLEMS) out.push(problem);
}

function validateStyleInput(raw: unknown, prefix: string, out: string[]): void {
  if (raw === undefined) return;
  if (!isRecord(raw)) {
    pushProblem(out, `${prefix}.style: expected object`);
    return;
  }
  if (raw.stroke !== undefined && !isStrokeColorId(raw.stroke)) {
    pushProblem(out, `${prefix}.style.stroke: must be one of ${STROKE_COLOR_IDS.join(', ')}`);
  }
  if (raw.fill !== undefined && !isFillColorId(raw.fill)) {
    pushProblem(out, `${prefix}.style.fill: invalid fill color id`);
  }
  if (raw.fillStyle !== undefined && !(FILL_STYLES as readonly unknown[]).includes(raw.fillStyle)) {
    pushProblem(out, `${prefix}.style.fillStyle: must be one of ${FILL_STYLES.join(', ')}`);
  }
  if (raw.strokeWidth !== undefined && (!isFiniteNum(raw.strokeWidth) || raw.strokeWidth <= 0)) {
    pushProblem(out, `${prefix}.style.strokeWidth: must be a positive number`);
  }
  if (
    raw.strokeStyle !== undefined &&
    !(STROKE_STYLES as readonly unknown[]).includes(raw.strokeStyle)
  ) {
    pushProblem(out, `${prefix}.style.strokeStyle: must be one of ${STROKE_STYLES.join(', ')}`);
  }
  if (
    raw.roughness !== undefined &&
    !(ROUGHNESS_LEVELS as readonly unknown[]).includes(raw.roughness)
  ) {
    pushProblem(out, `${prefix}.style.roughness: must be 0, 1, or 2`);
  }
  if (raw.corners !== undefined && !(CORNER_STYLES as readonly unknown[]).includes(raw.corners)) {
    pushProblem(out, `${prefix}.style.corners: must be one of ${CORNER_STYLES.join(', ')}`);
  }
}

function validateSharedElementFields(
  raw: Record<string, unknown>,
  prefix: string,
  out: string[],
  minPoints: number
): void {
  if (raw.width !== undefined && (!isFiniteNum(raw.width) || raw.width < 0)) {
    pushProblem(out, `${prefix}.width: must be a non-negative number`);
  }
  if (raw.height !== undefined && (!isFiniteNum(raw.height) || raw.height < 0)) {
    pushProblem(out, `${prefix}.height: must be a non-negative number`);
  }
  if (raw.angle !== undefined && !isFiniteNum(raw.angle)) {
    pushProblem(out, `${prefix}.angle: must be a finite number`);
  }
  if (raw.font !== undefined && !(TEXT_FONTS as readonly unknown[]).includes(raw.font)) {
    pushProblem(out, `${prefix}.font: must be one of ${TEXT_FONTS.join(', ')}`);
  }
  if (raw.fontSize !== undefined && (!isFiniteNum(raw.fontSize) || raw.fontSize <= 0)) {
    pushProblem(out, `${prefix}.fontSize: must be a positive number`);
  }
  if (raw.align !== undefined && !(TEXT_ALIGNS as readonly unknown[]).includes(raw.align)) {
    pushProblem(out, `${prefix}.align: must be one of ${TEXT_ALIGNS.join(', ')}`);
  }
  if (
    raw.verticalAlign !== undefined &&
    !(TEXT_VERTICAL_ALIGNS as readonly unknown[]).includes(raw.verticalAlign)
  ) {
    pushProblem(out, `${prefix}.verticalAlign: must be one of ${TEXT_VERTICAL_ALIGNS.join(', ')}`);
  }
  if (raw.points !== undefined) {
    if (!Array.isArray(raw.points) || raw.points.length < minPoints) {
      pushProblem(out, `${prefix}.points: must have at least ${minPoints} [x, y] point(s)`);
    } else if (!raw.points.every(isTuple)) {
      pushProblem(out, `${prefix}.points: every point must be a [number, number] tuple`);
    }
  }
  if (
    raw.pathType !== undefined &&
    !(LINEAR_PATH_TYPES as readonly unknown[]).includes(raw.pathType)
  ) {
    pushProblem(out, `${prefix}.pathType: must be one of ${LINEAR_PATH_TYPES.join(', ')}`);
  }
  if (raw.startHead !== undefined && !(ARROWHEADS as readonly unknown[]).includes(raw.startHead)) {
    pushProblem(out, `${prefix}.startHead: must be one of ${ARROWHEADS.join(', ')}`);
  }
  if (raw.endHead !== undefined && !(ARROWHEADS as readonly unknown[]).includes(raw.endHead)) {
    pushProblem(out, `${prefix}.endHead: must be one of ${ARROWHEADS.join(', ')}`);
  }
  for (const anchorKey of ['startAnchor', 'endAnchor'] as const) {
    const anchor = raw[anchorKey];
    if (anchor !== undefined) {
      if (!isTuple(anchor) || anchor[0] < 0 || anchor[0] > 1 || anchor[1] < 0 || anchor[1] > 1) {
        pushProblem(out, `${prefix}.${anchorKey}: must be [0..1, 0..1]`);
      }
    }
  }
  if (
    raw.labelPosition !== undefined &&
    (!isFiniteNum(raw.labelPosition) || raw.labelPosition < 0 || raw.labelPosition > 1)
  ) {
    pushProblem(out, `${prefix}.labelPosition: must be between 0 and 1`);
  }
  validateStyleInput(raw.style, prefix, out);
}

function checkElementInputs(rawElements: unknown): string[] {
  if (!Array.isArray(rawElements)) return [];
  const problems: string[] = [];
  for (let i = 0; i < rawElements.length && problems.length < MAX_CHECK_PROBLEMS; i += 1) {
    const raw = rawElements[i];
    const prefix = `elements[${i}]`;
    if (!isRecord(raw)) continue;

    if (!isKnownElementType(raw.type)) {
      pushProblem(problems, `${prefix}.type: must be one of ${KNOWN_ELEMENT_TYPES.join(', ')}`);
      continue;
    }

    if (raw.type === 'text') {
      if (typeof raw.text !== 'string' || raw.text.trim().length === 0) {
        pushProblem(problems, `${prefix}.text: required for text elements`);
      }
    }

    const isBoundArrow =
      raw.type === 'arrow' &&
      ((typeof raw.startElementId === 'string' && raw.startElementId.trim().length > 0) ||
        (typeof raw.endElementId === 'string' && raw.endElementId.trim().length > 0));

    if (!isBoundArrow) {
      if (!isFiniteNum(raw.x)) pushProblem(problems, `${prefix}.x: required`);
      if (!isFiniteNum(raw.y)) pushProblem(problems, `${prefix}.y: required`);
    } else {
      if (raw.x !== undefined && !isFiniteNum(raw.x)) {
        pushProblem(problems, `${prefix}.x: must be a finite number`);
      }
      if (raw.y !== undefined && !isFiniteNum(raw.y)) {
        pushProblem(problems, `${prefix}.y: must be a finite number`);
      }
    }

    const minPoints = raw.type === 'draw' ? 1 : 2;
    validateSharedElementFields(raw, prefix, problems, minPoints);
  }
  return problems;
}

function checkElementUpdates(rawUpdates: unknown): string[] {
  if (!Array.isArray(rawUpdates)) return [];
  const problems: string[] = [];
  for (let i = 0; i < rawUpdates.length && problems.length < MAX_CHECK_PROBLEMS; i += 1) {
    const raw = rawUpdates[i];
    const prefix = `updates[${i}]`;
    if (!isRecord(raw)) continue;
    for (const coordKey of ['x', 'y', 'dx', 'dy'] as const) {
      if (raw[coordKey] !== undefined && !isFiniteNum(raw[coordKey])) {
        pushProblem(problems, `${prefix}.${coordKey}: must be a finite number`);
      }
    }
    if (raw.text !== undefined && typeof raw.text !== 'string') {
      pushProblem(problems, `${prefix}.text: expected string`);
    }
    if (raw.label !== undefined && typeof raw.label !== 'string') {
      pushProblem(problems, `${prefix}.label: expected string`);
    }
    if (raw.zOrder !== undefined && !(Z_ORDER_OPS as readonly unknown[]).includes(raw.zOrder)) {
      pushProblem(problems, `${prefix}.zOrder: must be one of ${Z_ORDER_OPS.join(', ')}`);
    }
    validateSharedElementFields(raw, prefix, problems, 1);
  }
  return problems;
}

export const whiteboardActionCatalog: Record<
  WhiteboardAction['type'],
  ExtensionActionSpec<'whiteboard'>
> = {
  create_whiteboard: {
    domain: 'whiteboard',
    params: obj({ title: text, elements: elementsArraySchema }, ['title']),
    check: action => checkElementInputs(action.elements),
    riskTier: 'safe'
  },
  add_whiteboard_elements: {
    domain: 'whiteboard',
    params: obj({ tabId: str, elements: { ...elementsArraySchema, minItems: 1 } }, ['elements']),
    check: action => checkElementInputs(action.elements),
    riskTier: 'safe'
  },
  update_whiteboard_elements: {
    domain: 'whiteboard',
    params: obj({ tabId: str, updates: { type: 'array', minItems: 1, items: updateItemSchema } }, [
      'updates'
    ]),
    check: action => checkElementUpdates(action.updates),
    riskTier: 'write',
    approvalReason: 'This updates elements on the whiteboard.'
  },
  delete_whiteboard_elements: {
    domain: 'whiteboard',
    params: obj({ tabId: str, elementIds: idListSchema }, ['elementIds']),
    riskTier: 'write',
    approvalReason: 'This removes elements from the whiteboard.'
  },
  group_whiteboard_elements: {
    domain: 'whiteboard',
    params: obj(
      {
        tabId: str,
        elementIds: idListSchema,
        action: { type: 'string', enum: ['group', 'ungroup'] }
      },
      ['elementIds', 'action']
    ),
    check: action =>
      action.action === 'group' && Array.isArray(action.elementIds) && action.elementIds.length < 2
        ? ['elementIds: needs at least 2 item(s) to group']
        : [],
    riskTier: 'safe'
  },
  clear_whiteboard: {
    domain: 'whiteboard',
    params: obj({ tabId: str }),
    riskTier: 'destructive',
    approvalReason: 'This removes every element from the whiteboard.'
  }
};

export const whiteboardAiDomain = {
  id: 'whiteboard',
  label: 'Whiteboards',
  description: 'Read whiteboards and create, edit, connect, group, or clear diagram elements.'
} as const;

const MAX_CONTEXT_SCENE_CHARS = 12_000;

function truncate(textValue: string, max: number): string {
  return textValue.length > max ? `${textValue.slice(0, max)}…` : textValue;
}

export interface WhiteboardPromptContext {
  readonly activeTab?: {
    readonly documentKind?: string;
    readonly documentContent?: string;
  };
}

/** Whiteboard mode: freeform diagram canvas of shapes, connectors, labels and text. */
export const whiteboardPromptTool: ExtensionAIPromptTool<WhiteboardPromptContext, 'whiteboard'> = {
  name: 'whiteboard',
  domain: 'whiteboard',

  describeActions: () =>
    `- Create a whiteboard: { "type": "create_whiteboard", "title": "<title>", "elements": [<optional elements>] }\n` +
    `- Add whiteboard elements: { "type": "add_whiteboard_elements", "tabId": "<optional>", "elements": [<elements>] }\n` +
    `- Update whiteboard elements: { "type": "update_whiteboard_elements", "tabId": "<optional>", "updates": [{ "id": "<id>", ...fields }] }\n` +
    `- Delete whiteboard elements: { "type": "delete_whiteboard_elements", "tabId": "<optional>", "elementIds": ["<id>"] }\n` +
    `- Group or ungroup whiteboard elements: { "type": "group_whiteboard_elements", "tabId": "<optional>", "elementIds": ["<id1>", "<id2>"], "action": "group"|"ungroup" }\n` +
    `- Clear a whiteboard: { "type": "clear_whiteboard", "tabId": "<optional>" } — destructive, only on explicit request.\n` +
    `Element shapes: "rectangle", "diamond", "ellipse", "triangle", "line", "arrow", "text".\n` +
    `Box shapes take { "type", "x", "y", "width"?, "height"?, "label"?, "id"?, "style"? }. Shapes auto-grow vertically to fit long labels; use ~160x70 for boxes, ~160x90 for diamonds, and 80-120px gaps on a clean grid.\n` +
    `Standalone text takes { "type": "text", "x", "y", "text", "font"?, "fontSize"?, "align"? }.\n` +
    `Arrows connect shapes using "startElementId" and "endElementId" (can reference temporary "id" values in the same batch; omit "x"/"y"/"points" when both ends bind, or set "startAnchor"/"endAnchor": [0..1, 0..1]). Optional "pathType": "curved"|"sharp"|"elbow", "startHead"/"endHead": "none"|"arrow", "label", "labelPosition" (0..1).\n` +
    `Colors must be token ids only (never hex/rgb): stroke: default|gray|brown|orange|yellow|green|blue|purple|pink|red; fill: transparent or any stroke color. Style keys: "stroke", "fill", "fillStyle" (solid|hachure|cross-hatch), "strokeWidth", "strokeStyle" (solid|dashed|dotted), "roughness" (0|1|2), "corners" (sharp|round).\n` +
    `For updates/deletes/grouping, copy exact "id" values from Whiteboard scene or action results; "dx"/"dy" shift relatively, "label": "" removes a label, "startElementId": "" unbinds, "zOrder": "front"|"back"|"forward"|"backward".\n`,

  buildContextLines: appContext => {
    if (appContext.activeTab?.documentKind !== 'whiteboard') return [];
    const content = appContext.activeTab.documentContent;
    if (content === undefined) return [];
    const hint = '(Omit "tabId" on whiteboard actions — it defaults to this active tab.)';
    if (content.trim().length === 0) return [hint, 'Whiteboard scene: (empty)'];
    return [hint, `Whiteboard scene:\n${truncate(content, MAX_CONTEXT_SCENE_CHARS)}`];
  }
};

export const whiteboardAiContribution: ExtensionAiContribution<
  WhiteboardPromptContext,
  'whiteboard',
  WhiteboardAction['type']
> = {
  domain: whiteboardAiDomain,
  actions: whiteboardActionCatalog,
  promptTool: whiteboardPromptTool
};
