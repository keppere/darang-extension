import { describe, expect, it } from 'vitest';
import { collectDrawOpColorIds, type DrawOp } from './drawOps';

describe('collectDrawOpColorIds', () => {
  it('collects stroke and fill ids across all DrawOp variants including nested clips', () => {
    const ops: DrawOp[] = [
      {
        kind: 'path',
        commands: [
          { cmd: 'M', x: 0, y: 0 },
          { cmd: 'L', x: 10, y: 10 }
        ],
        stroke: 'blue',
        fill: 'transparent',
        strokeWidth: 2,
        strokeStyle: 'solid'
      },
      {
        kind: 'contour',
        points: [
          [0, 0],
          [5, 2],
          [8, 0]
        ],
        color: 'green'
      },
      {
        kind: 'rough',
        drawable: {
          shape: 'rectangle',
          sets: [{ type: 'path', ops: [{ op: 'move', data: [0, 0] }] }]
        },
        stroke: 'red',
        fill: 'yellow',
        strokeWidth: 2,
        strokeStyle: 'dashed'
      },
      {
        kind: 'clip',
        rect: { x: 20, y: 20, width: 40, height: 20 },
        mode: 'exclude',
        ops: [
          {
            kind: 'text',
            text: 'edge',
            bounds: { x: 20, y: 20, width: 40, height: 20 },
            color: 'purple',
            font: 'hand',
            fontSize: 16,
            lineHeight: 1.2,
            align: 'center',
            verticalAlign: 'middle'
          }
        ]
      }
    ];

    const ids = collectDrawOpColorIds(ops);
    expect(ids.strokes).toEqual(['blue', 'green', 'red', 'purple']);
    expect(ids.fills).toEqual(['transparent', 'yellow']);
  });
});
