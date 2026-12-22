import { describe, expect, it } from 'vitest';
import {
  createEmptyScene,
  type ArrowElement,
  type TextElement
} from '@ext/whiteboard/shared/format';
import { createWhiteboardSession } from '@ext/whiteboard/renderer/core/session';
import { createTextMeasureEnv } from '@ext/whiteboard/renderer/core/textLayout';
import { registerBuiltInElements } from '@ext/whiteboard/renderer/elements/index';
import { createElementRegistry } from '@ext/whiteboard/renderer/elements/registry';
import {
  addElementsToScene,
  clearWhiteboardScene,
  deleteElementsFromScene,
  groupElementsInScene,
  updateElementsInScene,
  type WhiteboardAiOpsDeps
} from './whiteboardAiOps';

function makeDeps(): WhiteboardAiOpsDeps {
  const elements = createElementRegistry();
  registerBuiltInElements(elements);
  let seq = 0;
  return {
    elements,
    measureEnv: createTextMeasureEnv((text, _font, fontSize) => text.length * fontSize * 0.58),
    nextId: () => `gen-${++seq}`,
    nextSeed: () => 42
  };
}

describe('whiteboardAiOps', () => {
  it('creates bound labels, auto-grows containers via session reconciler, and binds arrows via temp ids', () => {
    const deps = makeDeps();
    const session = createWhiteboardSession({ elements: deps.elements, env: deps.measureEnv });

    let elementIds: string[] = [];
    const committed = session.commit(scene => {
      const res = addElementsToScene(
        scene,
        [
          {
            id: 'api',
            type: 'rectangle',
            x: 0,
            y: 0,
            width: 120,
            height: 40,
            label: 'API Gateway Service with a Very Long Wrapped Title'
          },
          {
            id: 'db',
            type: 'ellipse',
            x: 280,
            y: 0,
            width: 140,
            height: 70,
            label: 'Postgres'
          },
          {
            type: 'arrow',
            startElementId: 'api',
            endElementId: 'db',
            label: 'queries',
            pathType: 'elbow'
          },
          {
            type: 'text',
            x: 0,
            y: -40,
            text: 'Architecture'
          }
        ],
        deps
      );
      elementIds = res.elementIds;
      return res.scene;
    });

    expect(committed).toBe(true);
    expect(elementIds).toEqual(['api', 'db', 'gen-1', 'gen-2']);

    const api = session.getElement('api')!;
    expect(api.height).toBeGreaterThan(40);

    const arrow = session.getElement('gen-1') as ArrowElement;
    expect(arrow.type).toBe('arrow');
    expect(arrow.startBinding?.elementId).toBe('api');
    expect(arrow.startBinding?.anchor).toEqual([1, 0.5]);
    expect(arrow.endBinding?.elementId).toBe('db');
    expect(arrow.endBinding?.anchor).toEqual([0, 0.5]);
    expect(arrow.pathType).toBe('elbow');

    const arrowLabel = session
      .getElements()
      .find(el => el.type === 'text' && (el as TextElement).containerId === arrow.id) as
      TextElement | undefined;
    expect(arrowLabel?.text).toBe('queries');

    const title = session.getElement('gen-2') as TextElement;
    expect(title.width).toBeGreaterThan(0);
    expect(title.height).toBeGreaterThan(0);
  });

  it('updates geometry (dx/dy), styles, bound labels, bindings, z-order, groups, deletes, and supports undo', () => {
    const deps = makeDeps();
    const session = createWhiteboardSession({ elements: deps.elements, env: deps.measureEnv });

    session.commit(
      scene =>
        addElementsToScene(
          scene,
          [
            { id: 'n1', type: 'rectangle', x: 0, y: 0, width: 120, height: 60, label: 'Node 1' },
            { id: 'n2', type: 'rectangle', x: 240, y: 0, width: 120, height: 60, label: 'Node 2' },
            { id: 'edge', type: 'arrow', startElementId: 'n1', endElementId: 'n2' }
          ],
          deps
        ).scene
    );

    session.commit(
      scene =>
        updateElementsInScene(
          scene,
          [
            { id: 'n1', dx: 20, dy: 30, style: { fill: 'green' }, label: 'Updated 1' },
            { id: 'n2', label: '', zOrder: 'back' },
            { id: 'edge', startElementId: '' }
          ],
          deps
        ).scene
    );

    expect(session.getElement('n1')?.x).toBe(20);
    expect(session.getElement('n1')?.y).toBe(30);
    expect(session.getElement('n1')?.style?.fill).toBe('green');
    const updatedLabel = session
      .getElements()
      .find(el => el.type === 'text' && (el as TextElement).containerId === 'n1') as TextElement;
    expect(updatedLabel.text).toBe('Updated 1');

    const n2Label = session
      .getElements()
      .find(el => el.type === 'text' && (el as TextElement).containerId === 'n2');
    expect(n2Label).toBeUndefined();
    expect(session.getElements()[0].id).toBe('n2');
    expect((session.getElement('edge') as ArrowElement).startBinding).toBeUndefined();

    session.commit(scene => groupElementsInScene(scene, ['n1', 'n2'], 'group', deps).scene);
    const groupId = session.getElement('n1')!.groupIds![0];
    expect(groupId).toBeTruthy();
    expect(session.getElement('n2')!.groupIds).toEqual([groupId]);

    session.commit(scene => groupElementsInScene(scene, ['n1'], 'ungroup', deps).scene);
    expect(session.getElement('n1')!.groupIds).toEqual([]);
    expect(session.getElement('n2')!.groupIds).toEqual([]);

    session.commit(scene => deleteElementsFromScene(scene, ['n1']).scene);
    expect(session.getElement('n1')).toBeUndefined();
    expect(
      session.getElements().find(el => (el as TextElement).containerId === 'n1')
    ).toBeUndefined();

    expect(session.undo()).toBe(true);
    expect(session.getElement('n1')).toBeDefined();

    session.commit(scene => clearWhiteboardScene(scene).scene);
    expect(session.getElements()).toEqual([]);
  });

  it('throws clear errors for missing targets, unbindable targets, and too-small groups', () => {
    const deps = makeDeps();
    const { scene } = addElementsToScene(
      createEmptyScene(),
      [{ id: 't1', type: 'text', x: 0, y: 0, text: 'Note' }],
      deps
    );

    expect(() =>
      addElementsToScene(
        scene,
        [{ type: 'arrow', startElementId: 'missing', endElementId: 't1' }],
        deps
      )
    ).toThrow(/does not exist/);

    expect(() =>
      addElementsToScene(scene, [{ type: 'arrow', startElementId: 't1', x: 100, y: 0 }], deps)
    ).toThrow(/cannot have an arrow bound/);

    expect(() => updateElementsInScene(scene, [{ id: 'nope', dx: 10 }], deps)).toThrow(
      /not found on this whiteboard/
    );

    expect(() => deleteElementsFromScene(scene, ['nope'])).toThrow(/not found on this whiteboard/);

    expect(() => groupElementsInScene(scene, ['t1'], 'group', deps)).toThrow(
      /At least 2 non-label elements/
    );
  });
});
