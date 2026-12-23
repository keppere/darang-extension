import { describe, expect, it } from 'vitest';
import {
  DEFAULT_ELEMENT_STYLE,
  isFillColorId,
  isStrokeColorId,
  type BaseElement
} from '@ext/whiteboard/shared/format';
import type { DrawOp, PathCommand, RoughOp } from '@ext/whiteboard/renderer/core/drawOps';
import type { Bounds, Outline, Point } from '@ext/whiteboard/renderer/core/geometry';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { STYLE_KEYS, type CreateInput, type ElementDefinition } from './types';

export interface ElementContractOptions<E extends BaseElement> {
  createInput?: Partial<CreateInput>;
  hitPoint?: (element: E) => Point;
  missPoint?: (element: E) => Point;
}

function assertFiniteBounds(bounds: Bounds): void {
  expect(Number.isFinite(bounds.x)).toBe(true);
  expect(Number.isFinite(bounds.y)).toBe(true);
  expect(Number.isFinite(bounds.width)).toBe(true);
  expect(Number.isFinite(bounds.height)).toBe(true);
  expect(bounds.width).toBeGreaterThanOrEqual(0);
  expect(bounds.height).toBeGreaterThanOrEqual(0);
}

function assertFinitePoints(points: readonly Point[]): void {
  for (const pt of points) {
    expect(Number.isFinite(pt.x)).toBe(true);
    expect(Number.isFinite(pt.y)).toBe(true);
  }
}

function assertOutlineValid(outline: Outline): void {
  switch (outline.kind) {
    case 'polygon':
      expect(outline.points.length).toBeGreaterThanOrEqual(3);
      assertFinitePoints(outline.points);
      break;
    case 'ellipse':
      expect(Number.isFinite(outline.cx)).toBe(true);
      expect(Number.isFinite(outline.cy)).toBe(true);
      expect(Number.isFinite(outline.rx) && outline.rx >= 0).toBe(true);
      expect(Number.isFinite(outline.ry) && outline.ry >= 0).toBe(true);
      break;
    case 'roundedRect':
      assertFiniteBounds({
        x: outline.x,
        y: outline.y,
        width: outline.width,
        height: outline.height
      });
      expect(Number.isFinite(outline.radius) && outline.radius >= 0).toBe(true);
      break;
    default: {
      const exhaustive: never = outline;
      throw new Error(`Unsupported outline kind: ${String(exhaustive)}`);
    }
  }
}

function assertPathCommandValid(cmd: PathCommand): void {
  switch (cmd.cmd) {
    case 'M':
    case 'L':
      expect(Number.isFinite(cmd.x)).toBe(true);
      expect(Number.isFinite(cmd.y)).toBe(true);
      break;
    case 'Q':
      expect(Number.isFinite(cmd.cx)).toBe(true);
      expect(Number.isFinite(cmd.cy)).toBe(true);
      expect(Number.isFinite(cmd.x)).toBe(true);
      expect(Number.isFinite(cmd.y)).toBe(true);
      break;
    case 'C':
      expect(Number.isFinite(cmd.c1x)).toBe(true);
      expect(Number.isFinite(cmd.c1y)).toBe(true);
      expect(Number.isFinite(cmd.c2x)).toBe(true);
      expect(Number.isFinite(cmd.c2y)).toBe(true);
      expect(Number.isFinite(cmd.x)).toBe(true);
      expect(Number.isFinite(cmd.y)).toBe(true);
      break;
    case 'Z':
      break;
    default: {
      const exhaustive: never = cmd;
      throw new Error(`Unsupported path command: ${String(exhaustive)}`);
    }
  }
}

function assertRoughOpValid(op: RoughOp): void {
  expect(['move', 'bcurveTo', 'lineTo']).toContain(op.op);
  for (const coord of op.data) {
    expect(Number.isFinite(coord)).toBe(true);
  }
}

function assertDrawOpsValid(ops: readonly DrawOp[]): void {
  for (const op of ops) {
    switch (op.kind) {
      case 'path':
        for (const cmd of op.commands) assertPathCommandValid(cmd);
        if (op.stroke !== undefined) expect(isStrokeColorId(op.stroke)).toBe(true);
        if (op.fill !== undefined) expect(isFillColorId(op.fill)).toBe(true);
        break;
      case 'contour':
        expect(isStrokeColorId(op.color)).toBe(true);
        for (const [x, y] of op.points) {
          expect(Number.isFinite(x)).toBe(true);
          expect(Number.isFinite(y)).toBe(true);
        }
        break;
      case 'rough':
        expect(typeof op.drawable.shape).toBe('string');
        expect(Array.isArray(op.drawable.sets)).toBe(true);
        for (const set of op.drawable.sets) {
          expect(['path', 'fillPath', 'fillSketch']).toContain(set.type);
          for (const roughOp of set.ops) assertRoughOpValid(roughOp);
        }
        if (op.stroke !== undefined) expect(isStrokeColorId(op.stroke)).toBe(true);
        if (op.fill !== undefined) expect(isFillColorId(op.fill)).toBe(true);
        expect(Number.isFinite(op.strokeWidth) && op.strokeWidth > 0).toBe(true);
        break;
      case 'clip':
        assertFiniteBounds(op.rect);
        expect(['exclude', 'include']).toContain(op.mode);
        assertDrawOpsValid(op.ops);
        break;
      case 'text':
        assertFiniteBounds(op.bounds);
        expect(isStrokeColorId(op.color)).toBe(true);
        expect(Number.isFinite(op.fontSize) && op.fontSize > 0).toBe(true);
        expect(Number.isFinite(op.lineHeight) && op.lineHeight > 0).toBe(true);
        break;
      default: {
        const exhaustive: never = op;
        throw new Error(`Unsupported DrawOp kind: ${String(exhaustive)}`);
      }
    }
  }
}

/**
 * Reusable Vitest suite verifying that an `ElementDefinition` fulfils the extension contract:
 * capabilities, creation, safe parsing with unknown-key retention and prototype-key stripping,
 * geometry bounds, hit testing, outline/textBox, immutable resize and DrawOp emission.
 */
export function describeElementContract<E extends BaseElement>(
  definition: ElementDefinition<E>,
  options: ElementContractOptions<E> = {}
): void {
  const buildInput = (overrides: Partial<CreateInput> = {}): CreateInput => ({
    id: 'contract-el-1',
    x: 10,
    y: 20,
    width: 120,
    height: 80,
    seed: 42,
    style: DEFAULT_ELEMENT_STYLE,
    ...options.createInput,
    ...overrides
  });

  describe(`ElementDefinition contract: ${definition.type}`, () => {
    it('declares valid capabilities', () => {
      expect(typeof definition.type).toBe('string');
      expect(definition.type.length).toBeGreaterThan(0);

      const { capabilities } = definition;
      expect(Array.isArray(capabilities.styles)).toBe(true);
      const uniqueStyles = new Set(capabilities.styles);
      expect(uniqueStyles.size).toBe(capabilities.styles.length);
      for (const styleKey of capabilities.styles) {
        expect((STYLE_KEYS as readonly string[]).includes(styleKey)).toBe(true);
      }

      expect(['box', 'endpoints']).toContain(capabilities.handles);
      expect(typeof capabilities.bindable).toBe('boolean');
      expect(typeof capabilities.labelable).toBe('boolean');

      if (capabilities.bindable) {
        expect(typeof definition.outline).toBe('function');
      }
    });

    it('creates valid elements from full and minimal CreateInput', () => {
      const full = definition.createDefault(buildInput());
      expect(full.id).toBe('contract-el-1');
      expect(full.type).toBe(definition.type);
      assertFiniteBounds(definition.bounds(full));

      const minimal = definition.createDefault({ id: 'contract-el-min', x: 0, y: 0 });
      expect(minimal.id).toBe('contract-el-min');
      expect(minimal.type).toBe(definition.type);
      assertFiniteBounds(definition.bounds(minimal));
    });

    it('parses valid JSON round-trips, preserves unknown fields and drops prototype keys', () => {
      const created = definition.createDefault(buildInput({ x: 12.3456, y: 78.9012 }));
      const rawJson = JSON.stringify({
        ...created,
        customFlag: true,
        customNested: { label: 'keep', prototype: 'drop-nested' },
        __proto__: { pollutedByProto: true },
        constructor: { pollutedByCtor: true },
        prototype: { pollutedByProtoProp: true }
      });

      const parsed = definition.parse(JSON.parse(rawJson) as unknown);
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.id).toBe(created.id);
      expect(parsed.type).toBe(definition.type);
      expect(parsed.x).toBe(12.3456);
      expect(parsed.y).toBe(78.9012);

      const record = parsed as unknown as Record<string, unknown>;
      expect(record.customFlag).toBe(true);
      expect(record.customNested).toEqual({ label: 'keep' });
      expect(Object.hasOwn(record, '__proto__')).toBe(false);
      expect(Object.hasOwn(record, 'constructor')).toBe(false);
      expect(Object.hasOwn(record, 'prototype')).toBe(false);
      expect(({} as Record<string, unknown>).pollutedByProto).toBeUndefined();
    });

    it('rejects malformed, mismatched or non-finite input on parse', () => {
      const created = definition.createDefault(buildInput());
      expect(definition.parse(null)).toBeNull();
      expect(definition.parse(undefined)).toBeNull();
      expect(definition.parse('not-an-object')).toBeNull();
      expect(definition.parse({ ...created, type: '__wrong_type__' })).toBeNull();
      expect(definition.parse({ ...created, id: '' })).toBeNull();
      expect(definition.parse({ ...created, x: Number.NaN })).toBeNull();
      expect(definition.parse({ ...created, y: Number.POSITIVE_INFINITY })).toBeNull();
      expect(definition.parse({ ...created, width: -1 })).toBeNull();
      expect(definition.parse({ ...created, height: -1 })).toBeNull();
    });

    it('computes finite bounds and handles hit testing', () => {
      const el = definition.createDefault(buildInput());
      const box = definition.bounds(el);
      assertFiniteBounds(box);

      const farMiss = options.missPoint
        ? options.missPoint(el)
        : { x: box.x - 10_000, y: box.y - 10_000 };
      expect(definition.hitTest(el, farMiss, 4)).toBe(false);

      const probe = options.hitPoint
        ? options.hitPoint(el)
        : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const probeResult = definition.hitTest(el, probe, 6);
      expect(typeof probeResult).toBe('boolean');
      if (options.hitPoint) {
        expect(probeResult).toBe(true);
      }
    });

    it('returns valid local outline and textBox when implemented', () => {
      const el = definition.createDefault(buildInput());
      if (definition.outline) {
        assertOutlineValid(definition.outline(el));
      }
      if (definition.textBox) {
        assertFiniteBounds(definition.textBox(el));
      }
    });

    it('resizes immutably without mutating the source element', () => {
      const env = createMockMeasureEnv();
      const el = definition.createDefault(buildInput());
      const beforeSnapshot = JSON.stringify(el);

      const boxResized = definition.resize(
        el,
        {
          kind: 'box',
          bounds: { x: 40, y: 50, width: 200, height: 110 },
          handle: 'se'
        },
        env
      );
      expect(JSON.stringify(el)).toBe(beforeSnapshot);
      expect(boxResized.id).toBe(el.id);
      expect(boxResized.type).toBe(el.type);
      assertFiniteBounds(definition.bounds(boxResized));

      if (definition.capabilities.handles === 'endpoints') {
        const endResized = definition.resize(
          el,
          { kind: 'endpoint', handle: 'end', point: { x: 260, y: 180 } },
          env
        );
        expect(JSON.stringify(el)).toBe(beforeSnapshot);
        expect(endResized.id).toBe(el.id);
        expect(endResized.type).toBe(el.type);
        assertFiniteBounds(definition.bounds(endResized));
      }
    });

    it('emits valid DrawOps with semantic colour ids and finite geometry', () => {
      const env = createMockMeasureEnv();
      const el = definition.createDefault(buildInput());
      const ops = definition.draw(el, { measureText: env.measureText });
      expect(Array.isArray(ops)).toBe(true);
      assertDrawOpsValid(ops);

      const opsWithLabel = definition.draw(el, {
        measureText: env.measureText,
        labelBox: { x: 20, y: 20, width: 60, height: 24 }
      });
      expect(Array.isArray(opsWithLabel)).toBe(true);
      assertDrawOpsValid(opsWithLabel);
    });
  });
}
