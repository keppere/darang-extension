import { describe, expect, it } from 'vitest';
import { validateAction } from '@shared/ai/actionCatalog';
import { whiteboardActionCatalog, whiteboardAiDomain, whiteboardPromptTool } from './ai';

const DOCUMENTED_ACTION_RE = /^- [^{\n]*\{\s*"type":\s*"([a-z_]+)"/gm;

describe('whiteboard shared AI catalog & prompt tool', () => {
  it('documents every catalog action in describeActions and ends in one newline under 2600 chars', () => {
    const text = whiteboardPromptTool.describeActions();
    const documented = [...text.matchAll(DOCUMENTED_ACTION_RE)].map(m => m[1]).sort();
    const inCatalog = Object.keys(whiteboardActionCatalog).sort();
    expect(documented).toEqual(inCatalog);
    expect(text.endsWith('\n') && !text.endsWith('\n\n')).toBe(true);
    expect(text.length).toBeLessThan(2_600);
    expect(whiteboardAiDomain.id).toBe('whiteboard');
  });

  it('validates element shapes, styles, points, anchors, and zOrder on whiteboard actions', () => {
    const check = (action: object) => validateAction(action as { type: string });

    expect(
      check({
        type: 'create_whiteboard',
        title: 'Arch',
        elements: [
          {
            id: 'api',
            type: 'rectangle',
            x: 0,
            y: 0,
            width: 160,
            height: 70,
            label: 'API',
            style: { stroke: 'blue', fill: 'blue', fillStyle: 'solid', roughness: 0 }
          },
          {
            id: 'db',
            type: 'ellipse',
            x: 260,
            y: 0,
            label: 'DB'
          },
          {
            type: 'arrow',
            startElementId: 'api',
            endElementId: 'db',
            startAnchor: [1, 0.5],
            endAnchor: [0, 0.5],
            pathType: 'elbow',
            label: 'SQL'
          }
        ]
      })
    ).toEqual([]);

    expect(
      check({
        type: 'add_whiteboard_elements',
        elements: [
          {
            type: 'rectangle',
            x: 10,
            y: 20,
            style: { stroke: '#ff0000', strokeWidth: -1 }
          }
        ]
      })
    ).toEqual([
      expect.stringContaining('style.stroke'),
      'elements[0].style.strokeWidth: must be a positive number'
    ]);

    expect(
      check({
        type: 'add_whiteboard_elements',
        elements: [{ type: 'arrow', x: 0, y: 0, startAnchor: [2, 0.5], labelPosition: 1.5 }]
      })
    ).toEqual([
      'elements[0].startAnchor: must be [0..1, 0..1]',
      'elements[0].labelPosition: must be between 0 and 1'
    ]);

    expect(
      check({
        type: 'update_whiteboard_elements',
        updates: [{ id: 'r1', dx: 10, zOrder: 'top' }]
      })
    ).toEqual(['updates[0].zOrder: must be one of front, back, forward, backward']);
  });

  it('builds context lines only for whiteboard tabs with documentContent', () => {
    expect(
      whiteboardPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'notebook', documentContent: '# note' }
      })
    ).toEqual([]);

    expect(
      whiteboardPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'whiteboard' }
      })
    ).toEqual([]);

    expect(
      whiteboardPromptTool.buildContextLines?.({
        activeTab: { documentKind: 'whiteboard', documentContent: '' }
      })
    ).toEqual([
      '(Omit "tabId" on whiteboard actions — it defaults to this active tab.)',
      'Whiteboard scene: (empty)'
    ]);

    const lines = whiteboardPromptTool.buildContextLines?.({
      activeTab: { documentKind: 'whiteboard', documentContent: '{"elementCount":1}' }
    });
    expect(lines).toEqual([
      '(Omit "tabId" on whiteboard actions — it defaults to this active tab.)',
      'Whiteboard scene:\n{"elementCount":1}'
    ]);
  });
});
