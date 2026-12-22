import type React from 'react';
import { useRef } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Slash
} from 'lucide-react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import { Button, SegmentedControl, type SegmentOption } from '@host/renderer/ui';
import {
  ARROWHEADS,
  CORNER_STYLES,
  FILL_COLOR_IDS,
  FILL_STYLES,
  LINEAR_PATH_TYPES,
  STROKE_COLOR_IDS,
  STROKE_STYLES,
  type Arrowhead,
  type CornerStyle,
  type ElementStyle,
  type FillColorId,
  type FillStyle,
  type LinearPathType,
  type Roughness,
  type StrokeColorId,
  type StrokeStyle,
  type TextAlign,
  type TextFont,
  type TextVerticalAlign
} from '@ext/whiteboard/shared/format';
import type { EditorContext, EditorMode } from '@ext/whiteboard/renderer/core/editorContext';
import type { StyleKey } from '@ext/whiteboard/renderer/elements/types';
import type { InteractionStoreApi } from './interactionStore';
import { saveStoredStyleDefaults, type ExtraStyleDefaults } from './styleDefaults';
import {
  applyStylePatchToElements,
  applyStylePatchToScene,
  collectSupportedStyleKeys,
  isElementStyleKey,
  readStyleDisplayValue,
  resolveStyleTargets,
  type StyleChangePatch
} from './styleHelpers';

export interface WhiteboardStylePanelProps {
  ctx: EditorContext;
  interactionStore: InteractionStoreApi;
  mode: EditorMode;
  onFocusCanvas?: () => void;
}

const STROKE_WIDTH_OPTIONS: SegmentOption<string>[] = [
  { value: '1', label: 'Thin', title: 'Thin stroke (1px)' },
  { value: '2', label: 'Med', title: 'Medium stroke (2px)' },
  { value: '4', label: 'Bold', title: 'Bold stroke (4px)' }
];

const STROKE_STYLE_OPTIONS: SegmentOption<StrokeStyle>[] = STROKE_STYLES.map(value => ({
  value,
  label: value === 'solid' ? 'Solid' : value === 'dashed' ? 'Dash' : 'Dot',
  title: `${value[0].toUpperCase()}${value.slice(1)} stroke`
}));

const FILL_STYLE_OPTIONS: SegmentOption<FillStyle>[] = FILL_STYLES.map(value => ({
  value,
  label: value === 'solid' ? 'Solid' : value === 'hachure' ? 'Hachure' : 'Cross',
  title: `${value[0].toUpperCase()}${value.slice(1)} fill`
}));

const ROUGHNESS_OPTIONS: SegmentOption<string>[] = [
  { value: '0', label: 'Clean', title: 'Clean (roughness 0)' },
  { value: '1', label: 'Sketch', title: 'Sketch (roughness 1)' },
  { value: '2', label: 'Cartoon', title: 'Cartoon (roughness 2)' }
];

const CORNER_OPTIONS: SegmentOption<CornerStyle>[] = CORNER_STYLES.map(value => ({
  value,
  label: value === 'sharp' ? 'Sharp' : 'Round',
  title: `${value[0].toUpperCase()}${value.slice(1)} corners`
}));

const PATH_TYPE_OPTIONS: SegmentOption<LinearPathType>[] = LINEAR_PATH_TYPES.map(value => ({
  value,
  label: value === 'sharp' ? 'Sharp' : value === 'curved' ? 'Curved' : 'Elbow',
  title: `${value[0].toUpperCase()}${value.slice(1)} line`
}));

const ARROWHEAD_OPTIONS: SegmentOption<Arrowhead>[] = ARROWHEADS.map(value => ({
  value,
  label: value === 'none' ? 'None' : 'Arrow',
  title: value === 'none' ? 'No arrowhead' : 'Arrowhead'
}));

const FONT_OPTIONS: SegmentOption<TextFont>[] = [
  { value: 'normal', label: 'Normal', title: 'Normal UI font' },
  { value: 'hand', label: 'Hand', title: 'Handwritten font' }
];

const FONT_SIZE_OPTIONS: SegmentOption<string>[] = [
  { value: '14', label: 'S', title: 'Small (14px)' },
  { value: '20', label: 'M', title: 'Medium (20px)' },
  { value: '28', label: 'L', title: 'Large (28px)' },
  { value: '36', label: 'XL', title: 'Extra large (36px)' }
];

const ALIGN_OPTIONS: SegmentOption<TextAlign>[] = [
  { value: 'left', label: <AlignLeft size={13} />, title: 'Align left' },
  { value: 'center', label: <AlignCenter size={13} />, title: 'Align center' },
  { value: 'right', label: <AlignRight size={13} />, title: 'Align right' }
];

const VERTICAL_ALIGN_OPTIONS: SegmentOption<TextVerticalAlign>[] = [
  { value: 'top', label: <AlignVerticalJustifyStart size={13} />, title: 'Align top' },
  { value: 'middle', label: <AlignVerticalJustifyCenter size={13} />, title: 'Align middle' },
  { value: 'bottom', label: <AlignVerticalJustifyEnd size={13} />, title: 'Align bottom' }
];

function ColorSwatchGrid<T extends string>({
  label,
  testIdPrefix,
  colors,
  value,
  cssVarPrefix,
  onSelect
}: {
  label: string;
  testIdPrefix: string;
  colors: readonly T[];
  value: string | number | undefined;
  cssVarPrefix: string;
  onSelect: (colorId: T) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-text-secondary text-[11px] font-semibold select-none">{label}</span>
      <div className="flex flex-wrap gap-1">
        {colors.map(colorId => {
          const isSelected = value === colorId;
          const isTransparent = colorId === 'transparent';
          return (
            <Button
              key={colorId}
              type="button"
              variant="icon"
              size="sm"
              aria-label={`${label} ${colorId}`}
              aria-pressed={isSelected}
              data-testid={`${testIdPrefix}-${colorId}`}
              className={`border-border! h-5! w-5! rounded-sm ${
                isSelected ? 'ring-accent ring-offset-bg-elevated ring-2 ring-offset-1' : ''
              }`}
              onClick={() => onSelect(colorId)}
            >
              {isTransparent ? (
                <Slash size={11} className="text-text-muted" />
              ) : (
                <span
                  className="border-border-muted block h-3.5 w-3.5 rounded-[2px] border"
                  style={{ backgroundColor: `var(${cssVarPrefix}${colorId})` }}
                />
              )}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

function renderStyleControl(
  key: StyleKey,
  rawValue: string | number | undefined,
  applyChange: (patch: StyleChangePatch) => void
): React.ReactNode {
  const strValue = rawValue !== undefined ? String(rawValue) : '';

  switch (key) {
    case 'stroke':
      return (
        <ColorSwatchGrid<StrokeColorId>
          key={key}
          label="Stroke"
          testIdPrefix="wb-style-stroke"
          colors={STROKE_COLOR_IDS}
          value={rawValue}
          cssVarPrefix="--color-wb-stroke-"
          onSelect={color => applyChange({ key: 'stroke', value: color })}
        />
      );
    case 'fill':
      return (
        <ColorSwatchGrid<FillColorId>
          key={key}
          label="Fill"
          testIdPrefix="wb-style-fill"
          colors={FILL_COLOR_IDS}
          value={rawValue}
          cssVarPrefix="--color-wb-fill-"
          onSelect={color => applyChange({ key: 'fill', value: color })}
        />
      );
    case 'fillStyle':
      return (
        <div key={key} data-testid="wb-style-fillStyle">
          <SegmentedControl<FillStyle>
            label="Fill style"
            size="sm"
            value={strValue as FillStyle}
            options={FILL_STYLE_OPTIONS}
            onChange={value => applyChange({ key: 'fillStyle', value })}
          />
        </div>
      );
    case 'strokeWidth':
      return (
        <div key={key} data-testid="wb-style-strokeWidth">
          <SegmentedControl<string>
            label="Stroke width"
            size="sm"
            value={strValue}
            options={STROKE_WIDTH_OPTIONS}
            onChange={value => applyChange({ key: 'strokeWidth', value: Number(value) })}
          />
        </div>
      );
    case 'strokeStyle':
      return (
        <div key={key} data-testid="wb-style-strokeStyle">
          <SegmentedControl<StrokeStyle>
            label="Stroke style"
            size="sm"
            value={strValue as StrokeStyle}
            options={STROKE_STYLE_OPTIONS}
            onChange={value => applyChange({ key: 'strokeStyle', value })}
          />
        </div>
      );
    case 'roughness':
      return (
        <div key={key} data-testid="wb-style-roughness">
          <SegmentedControl<string>
            label="Sloppiness"
            size="sm"
            value={strValue}
            options={ROUGHNESS_OPTIONS}
            onChange={value => applyChange({ key: 'roughness', value: Number(value) as Roughness })}
          />
        </div>
      );
    case 'corners':
      return (
        <div key={key} data-testid="wb-style-corners">
          <SegmentedControl<CornerStyle>
            label="Corners"
            size="sm"
            value={strValue as CornerStyle}
            options={CORNER_OPTIONS}
            onChange={value => applyChange({ key: 'corners', value })}
          />
        </div>
      );
    case 'pathType':
      return (
        <div key={key} data-testid="wb-style-pathType">
          <SegmentedControl<LinearPathType>
            label="Line type"
            size="sm"
            value={strValue as LinearPathType}
            options={PATH_TYPE_OPTIONS}
            onChange={value => applyChange({ key: 'pathType', value })}
          />
        </div>
      );
    case 'startHead':
      return (
        <div key={key} data-testid="wb-style-startHead">
          <SegmentedControl<Arrowhead>
            label="Start head"
            size="sm"
            value={strValue as Arrowhead}
            options={ARROWHEAD_OPTIONS}
            onChange={value => applyChange({ key: 'startHead', value })}
          />
        </div>
      );
    case 'endHead':
      return (
        <div key={key} data-testid="wb-style-endHead">
          <SegmentedControl<Arrowhead>
            label="End head"
            size="sm"
            value={strValue as Arrowhead}
            options={ARROWHEAD_OPTIONS}
            onChange={value => applyChange({ key: 'endHead', value })}
          />
        </div>
      );
    case 'font':
      return (
        <div key={key} data-testid="wb-style-font">
          <SegmentedControl<TextFont>
            label="Font"
            size="sm"
            value={strValue as TextFont}
            options={FONT_OPTIONS}
            onChange={value => applyChange({ key: 'font', value })}
          />
        </div>
      );
    case 'fontSize':
      return (
        <div key={key} data-testid="wb-style-fontSize">
          <SegmentedControl<string>
            label="Font size"
            size="sm"
            value={strValue}
            options={FONT_SIZE_OPTIONS}
            onChange={value => applyChange({ key: 'fontSize', value: Number(value) })}
          />
        </div>
      );
    case 'align':
      return (
        <div key={key} data-testid="wb-style-align">
          <SegmentedControl<TextAlign>
            label="Align"
            size="sm"
            value={strValue as TextAlign}
            options={ALIGN_OPTIONS}
            onChange={value => applyChange({ key: 'align', value })}
          />
        </div>
      );
    case 'verticalAlign':
      return (
        <div key={key} data-testid="wb-style-verticalAlign">
          <SegmentedControl<TextVerticalAlign>
            label="Vertical align"
            size="sm"
            value={strValue as TextVerticalAlign}
            options={VERTICAL_ALIGN_OPTIONS}
            onChange={value => applyChange({ key: 'verticalAlign', value })}
          />
        </div>
      );
    default: {
      const exhaustive: never = key;
      return exhaustive;
    }
  }
}

/**
 * Capability-driven style inspector for the active tool defaults and selected elements.
 * Never switches on `element.type`; renders controls exclusively for supported `StyleKey`s.
 */
export function WhiteboardStylePanel({
  ctx,
  interactionStore,
  mode,
  onFocusCanvas
}: WhiteboardStylePanelProps) {
  const { activeToolId, currentStyle, extraStyle, selection, editingTextId, previewElements } =
    useStore(
      interactionStore,
      useShallow(state => ({
        activeToolId: state.activeToolId,
        currentStyle: state.currentStyle,
        extraStyle: state.extraStyle,
        selection: state.selection,
        editingTextId: state.editingTextId,
        previewElements: state.previewElements
      }))
    );
  const lastInteractionWasPointerRef = useRef(false);

  if (mode !== 'edit') return null;

  const getDef = (type: string) => ctx.getElementDefinition?.(type);
  const targets = resolveStyleTargets(ctx.getElements(), selection, editingTextId, previewElements);
  const supportedKeys = collectSupportedStyleKeys(targets, activeToolId, getDef);
  if (supportedKeys.length === 0) return null;

  const defaults = { style: currentStyle, extra: extraStyle };

  const applyChange = (patch: StyleChangePatch): void => {
    const store = interactionStore.getState();
    if (isElementStyleKey(patch.key)) {
      store.patchCurrentStyle({ [patch.key]: patch.value } as Partial<ElementStyle>);
    } else {
      store.patchExtraStyle({ [patch.key]: patch.value } as Partial<ExtraStyleDefaults>);
    }
    const nextState = interactionStore.getState();
    saveStoredStyleDefaults({
      style: nextState.currentStyle,
      extra: nextState.extraStyle
    });

    if (targets.length > 0) {
      const targetIds = new Set(targets.map(t => t.id));
      const isEditingPreview =
        store.editingTextId !== undefined &&
        store.previewElements.some(el => el.id === store.editingTextId);
      if (isEditingPreview) {
        ctx.setPreviewElements(
          applyStylePatchToElements(
            store.previewElements,
            targetIds,
            patch,
            getDef,
            ctx.measureText
          )
        );
      } else {
        ctx.commit(
          scene => applyStylePatchToScene(scene, targetIds, patch, getDef, ctx.measureText),
          `Update ${patch.key}`
        );
      }
    }
  };

  return (
    <aside
      aria-label="Style controls"
      data-testid="whiteboard-style-panel"
      className="bg-bg-elevated border-border absolute top-3 left-3 z-20 flex max-h-[calc(100%-148px)] w-52 flex-col gap-2.5 overflow-y-auto rounded-md border p-2.5 shadow-lg @[580px]:max-h-[calc(100%-116px)] @[840px]:max-h-[calc(100%-72px)]"
      onMouseDown={event => {
        if (interactionStore.getState().editingTextId !== undefined) {
          // Keep focus inside the active text editor while adjusting its styles
          event.preventDefault();
        }
      }}
      onPointerDown={() => {
        lastInteractionWasPointerRef.current = true;
      }}
      onKeyDown={() => {
        lastInteractionWasPointerRef.current = false;
      }}
      onClick={event => {
        const fromPointer = event.detail > 0 || lastInteractionWasPointerRef.current;
        lastInteractionWasPointerRef.current = false;
        if (fromPointer && interactionStore.getState().editingTextId === undefined) {
          onFocusCanvas?.();
        }
      }}
    >
      {supportedKeys.map(key =>
        renderStyleControl(key, readStyleDisplayValue(targets, key, defaults, getDef), applyChange)
      )}
    </aside>
  );
}
