// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_ELEMENT_STYLE, type TextElement } from '@ext/whiteboard/shared/format';
import { createMockMeasureEnv } from '@ext/whiteboard/renderer/core/testContext';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { arrowElement } from '@ext/whiteboard/renderer/elements/arrow';
import { drawElement } from '@ext/whiteboard/renderer/elements/draw';
import { rectangleElement } from '@ext/whiteboard/renderer/elements/rectangle';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import { textElement } from '@ext/whiteboard/renderer/elements/text';
import {
  STYLE_DEFAULTS_STORAGE_KEY,
  createInitialStyleDefaults,
  loadStoredStyleDefaults,
  saveStoredStyleDefaults
} from './styleDefaults';
import {
  applyStylePatchToScene,
  collectSupportedStyleKeys,
  readStyleDisplayValue,
  resolveStyleTargets
} from './styleHelpers';

afterEach(() => {
  localStorage.removeItem(STYLE_DEFAULTS_STORAGE_KEY);
});

describe('styleDefaults localStorage persistence', () => {
  it('starts with Sketch (roughness 1) and handwritten font by default', () => {
    const defaults = loadStoredStyleDefaults();
    expect(defaults.style.roughness).toBe(1);
    expect(defaults.extra.font).toBe('hand');
    expect(defaults.extra.pathType).toBe('curved');
    expect(defaults.style.stroke).toBe('default');
    expect(defaults.style.fill).toBe('transparent');
  });

  it('saves and reloads remembered defaults while sanitizing corrupt values', () => {
    const initial = createInitialStyleDefaults();
    initial.style.stroke = 'blue';
    initial.style.roughness = 2;
    initial.extra.font = 'normal';
    initial.extra.fontSize = 28;
    initial.extra.pathType = 'elbow';
    saveStoredStyleDefaults(initial);

    const reloaded = loadStoredStyleDefaults();
    expect(reloaded.style.stroke).toBe('blue');
    expect(reloaded.style.roughness).toBe(2);
    expect(reloaded.extra.font).toBe('normal');
    expect(reloaded.extra.fontSize).toBe(28);
    expect(reloaded.extra.pathType).toBe('elbow');

    // Corrupt localStorage payload safely falls back field-by-field
    localStorage.setItem(
      STYLE_DEFAULTS_STORAGE_KEY,
      JSON.stringify({
        style: { stroke: 'invalid-hex', roughness: 99, fill: 'green' },
        extra: { font: 'comic', fontSize: -5, align: 'center', pathType: 'zigzag' }
      })
    );
    const sanitized = loadStoredStyleDefaults();
    expect(sanitized.style.stroke).toBe('default');
    expect(sanitized.style.roughness).toBe(1);
    expect(sanitized.style.fill).toBe('green');
    expect(sanitized.extra.font).toBe('hand');
    expect(sanitized.extra.fontSize).toBe(20);
    expect(sanitized.extra.align).toBe('center');
    expect(sanitized.extra.pathType).toBe('curved');
  });
});

describe('capability-driven styleHelpers', () => {
  it('computes union of supported keys, detects mixed values, and updates only capable targets', () => {
    const registry = createElementRegistry();
    registry.register(rectangleElement);
    registry.register(arrowElement);
    registry.register(drawElement);
    registry.register(textElement);
    const getDef = (type: string) => registry.get(type);

    const r1 = rectangleElement.createDefault({
      id: 'r1',
      x: 10,
      y: 10,
      style: { ...DEFAULT_ELEMENT_STYLE, stroke: 'blue', roughness: 1 }
    });
    const a1 = arrowElement.createDefault({
      id: 'a1',
      x: 120,
      y: 20,
      style: { ...DEFAULT_ELEMENT_STYLE, stroke: 'red', roughness: 1 },
      endHead: 'arrow'
    });
    const t1 = textElement.createDefault({
      id: 't1',
      x: 200,
      y: 40,
      text: 'Hello',
      font: 'hand',
      fontSize: 20
    });
    const label = textElement.createDefault({
      id: 'lbl1',
      x: 20,
      y: 20,
      text: 'Box label',
      containerId: 'r1'
    });

    const elements = [r1, label, a1, t1];
    // Selecting r1 resolves both r1 and its bound label
    const rectTargets = resolveStyleTargets(elements, ['r1'], undefined);
    expect(rectTargets.map(el => el.id)).toEqual(['r1', 'lbl1']);
    const rectKeys = collectSupportedStyleKeys(rectTargets, 'select', getDef);
    expect(rectKeys).toContain('corners');
    expect(rectKeys).toContain('font');
    expect(rectKeys).not.toContain('endHead');

    // Empty selection uses active tool's element capabilities (pen -> draw)
    expect(collectSupportedStyleKeys([], 'pen', getDef)).toEqual(['stroke', 'strokeWidth']);

    // Mixed stroke returns undefined; shared roughness returns 1
    const defaults = createInitialStyleDefaults();
    expect(readStyleDisplayValue([r1, a1], 'stroke', defaults, getDef)).toBeUndefined();
    expect(readStyleDisplayValue([r1, a1], 'roughness', defaults, getDef)).toBe(1);

    // Apply fontSize update via session.commit: updates standalone text & re-measures
    const env = createMockMeasureEnv();
    const session = createWhiteboardSession({ elements: registry, env });
    session.commit(s => ({ ...s, elements: [r1, label, a1, t1] }));

    const targetIds = new Set(['r1', 'lbl1', 'a1', 't1']);
    session.commit(s =>
      applyStylePatchToScene(s, targetIds, { key: 'fontSize', value: 36 }, getDef, env.measureText)
    );
    const updatedText = session.getElement('t1') as TextElement;
    const updatedLabel = session.getElement('lbl1') as TextElement;
    expect(updatedText.fontSize).toBe(36);
    expect(updatedText.height).toBeGreaterThan(25);
    expect(updatedLabel.fontSize).toBe(36);

    // Updating corners applies only to rectangle (arrow/text do not declare corners)
    session.commit(s =>
      applyStylePatchToScene(
        s,
        targetIds,
        { key: 'corners', value: 'sharp' },
        getDef,
        env.measureText
      )
    );
    expect(session.getElement('r1')?.style).toMatchObject({ corners: 'sharp' });
    expect(session.getElement('a1')?.style).toMatchObject({ corners: 'round' });

    // Missing pathType reads as 'sharp'; changing pathType keeps points
    const legacyArrow = {
      ...a1,
      id: 'a-legacy',
      points: [
        [0, 0],
        [40, 20],
        [80, 0]
      ] as [number, number][]
    };
    delete (legacyArrow as { pathType?: unknown }).pathType;
    expect(readStyleDisplayValue([legacyArrow], 'pathType', defaults, getDef)).toBe('sharp');
    expect(readStyleDisplayValue([a1, legacyArrow], 'pathType', defaults, getDef)).toBeUndefined();

    const patchedScene = applyStylePatchToScene(
      { ...session.getScene(), elements: [legacyArrow] },
      new Set(['a-legacy']),
      { key: 'pathType', value: 'elbow' },
      getDef,
      env.measureText
    );
    const updatedLegacy = patchedScene.elements[0] as typeof legacyArrow;
    expect(updatedLegacy.pathType).toBe('elbow');
    expect(updatedLegacy.points).toEqual([
      [0, 0],
      [40, 20],
      [80, 0]
    ]);
  });
});
