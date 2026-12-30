import { RoughGenerator } from 'roughjs/bin/generator';
import type { Options } from 'roughjs/bin/core';
import type { BaseElement, StrokeStyle } from '@ext/whiteboard/shared/format';
import type { DrawOp, PathCommand, RoughDrawable } from '@ext/whiteboard/renderer/core/drawOps';
import { hatchOutline, outlinePolygon } from './hatching';

let sharedGenerator: RoughGenerator | undefined;

/** Return a lazy singleton DOM-free `RoughGenerator`. */
export function getRoughGenerator(): RoughGenerator {
  if (!sharedGenerator) {
    sharedGenerator = new RoughGenerator();
  }
  return sharedGenerator;
}

export function getDashArray(strokeStyle: StrokeStyle, strokeWidth: number): number[] | undefined {
  if (strokeStyle === 'dashed') return [8, 8 + strokeWidth];
  if (strokeStyle === 'dotted') return [1.5, 6 + strokeWidth];
  return undefined;
}

/**
 * Scale down roughness on very small shapes so hand-drawn jitter does not swallow the geometry,
 * matching Excalidraw's `adjustRoughness` heuristic.
 */
export function adjustRoughness(
  roughness: number,
  width: number,
  height: number,
  hasRoundness: boolean,
  isLinear: boolean
): number {
  if (roughness <= 0) return 0;
  const maxSize = Math.max(width, height);
  const minSize = Math.min(width, height);

  if (
    (minSize >= 20 && maxSize >= 50) ||
    (minSize >= 15 && hasRoundness) ||
    (isLinear && maxSize >= 50)
  ) {
    return roughness;
  }

  return Math.min(roughness / (maxSize < 10 ? 3 : 2), 2.5);
}

export interface RoughOptionsParams {
  continuousPath?: boolean;
  isLinear?: boolean;
  fillAllowed?: boolean;
  roughnessOverride?: number;
  curveFitting?: number;
}

/** Build deterministic roughjs options from an element's style, dimensions and seed. */
export function buildRoughOptions(
  el: Pick<BaseElement, 'width' | 'height' | 'seed' | 'style'>,
  params: RoughOptionsParams = {}
): Options {
  const { style } = el;
  const isLinear = params.isLinear ?? false;
  const hasRoundness = !isLinear && style.corners === 'round';
  const isSolidStroke = style.strokeStyle === 'solid';
  const effectiveRoughness =
    params.roughnessOverride ??
    adjustRoughness(style.roughness, el.width, el.height, hasRoundness, isLinear);

  const options: Options = {
    seed: el.seed,
    strokeLineDash: getDashArray(style.strokeStyle, style.strokeWidth),
    // Disable multi-stroke for dashed/dotted strokes so dashes do not visually overlap.
    disableMultiStroke: !isSolidStroke,
    strokeWidth: isSolidStroke ? style.strokeWidth : style.strokeWidth + 0.5,
    fillWeight: style.strokeWidth / 2,
    hachureGap: style.strokeWidth * 4,
    roughness: effectiveRoughness,
    stroke: 'stroke',
    preserveVertices: Boolean(params.continuousPath) || style.roughness < 2
  };

  if (params.fillAllowed && style.fill !== 'transparent') {
    options.fillStyle = style.fillStyle;
    options.fill = 'fill';
  }

  if (params.curveFitting !== undefined) {
    options.curveFitting = params.curveFitting;
  }

  return options;
}

export interface ClosedShapeDrawConfig {
  el: BaseElement;
  cleanCommands: PathCommand[];
  generateRough: (generator: RoughGenerator, options: Options) => RoughDrawable;
  continuousRough?: boolean;
  curveFitting?: number;
}

function drawHatched(
  generateRough: ClosedShapeDrawConfig['generateRough'],
  options: Options
): RoughDrawable {
  const generator = getRoughGenerator();
  const outline = generateRough(generator, { ...options, fill: undefined });
  const polygon = outlinePolygon(outline, !options.disableMultiStroke);
  return {
    shape: outline.shape,
    sets: [{ type: 'fillSketch', ops: hatchOutline(generator, polygon, options) }, ...outline.sets]
  };
}

/**
 * Emit `DrawOp[]` for closed shapes (`rectangle`, `diamond`, `ellipse`):
 * - Clean (`roughness === 0`): crisp `DrawPathOp`; adds a roughness-0 fill-only `DrawRoughOp`
 *   when `fillStyle` is `'hachure'` or `'cross-hatch'` so pattern fills use `palette.fill`.
 * - Sketch / Cartoon (`roughness === 1 | 2`): single `DrawRoughOp` seeded by `el.seed`.
 */
export function drawClosedShape({
  el,
  cleanCommands,
  generateRough,
  continuousRough = false,
  curveFitting
}: ClosedShapeDrawConfig): DrawOp[] {
  const { style } = el;
  const hasFill = style.fill !== 'transparent';

  if (style.roughness === 0) {
    const ops: DrawOp[] = [];
    const needsPatternFill = hasFill && style.fillStyle !== 'solid';

    if (needsPatternFill) {
      const options = buildRoughOptions(el, {
        continuousPath: continuousRough,
        fillAllowed: true,
        roughnessOverride: 0,
        curveFitting
      });
      const [hatching] = drawHatched(generateRough, options).sets;
      ops.push({
        kind: 'rough',
        drawable: { shape: 'hatching', sets: [hatching] },
        fill: style.fill,
        strokeWidth: style.strokeWidth,
        strokeStyle: style.strokeStyle,
        fillWeight: style.strokeWidth / 2
      });
    }

    ops.push({
      kind: 'path',
      commands: cleanCommands,
      stroke: style.stroke,
      ...(hasFill && !needsPatternFill ? { fill: style.fill } : {}),
      strokeWidth: style.strokeWidth,
      strokeStyle: style.strokeStyle,
      lineCap: 'round',
      lineJoin: 'round'
    });
    return ops;
  }

  const options = buildRoughOptions(el, {
    continuousPath: continuousRough,
    fillAllowed: true,
    curveFitting
  });

  return [
    {
      kind: 'rough',
      drawable:
        hasFill && style.fillStyle !== 'solid'
          ? drawHatched(generateRough, options)
          : generateRough(getRoughGenerator(), options),
      stroke: style.stroke,
      ...(hasFill ? { fill: style.fill } : {}),
      strokeWidth: style.strokeWidth,
      strokeStyle: style.strokeStyle,
      fillWeight: style.strokeWidth / 2
    }
  ];
}
