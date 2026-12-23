import { describe, expect, it } from 'vitest';
import { REMOVE } from './controls';
import {
  listAdd,
  listEdit,
  listModel,
  listRemove,
  listRestore,
  mapAdd,
  mapEdit,
  mapModel,
  mapRemove,
  mapRestore,
  matchOrigins,
  pairsValue,
  type Pairs
} from './gridModel';
import type { OverviewTable, OverviewTableEdit } from '../overview/types';

const live = [
  { name: 'web', image: 'nginx:1', ports: [{ containerPort: 80 }] },
  { name: 'db', image: 'pg:15' },
  { name: 'cache', image: 'redis:7' }
];
const table: OverviewTable = {
  headers: ['Name', 'Image', 'State'],
  lines: [
    ['web', 'nginx:1', 'Running'],
    ['db', 'pg:15', 'Running'],
    ['cache', 'redis:7', 'Waiting']
  ]
};
const edit: OverviewTableEdit = {
  path: ['spec', 'containers'],
  key: 'name',
  columns: [
    { field: ['name'], control: { type: 'string' } },
    { field: ['image'], control: { type: 'string' } },
    undefined
  ],
  addable: true,
  removable: true,
  newItem: { name: '' }
};
const model = (items: unknown[]) => listModel(table, edit, live, items).rows;

describe('matchOrigins', () => {
  it('matches unchanged items, then by key, then by place when a field is still shared', () => {
    const items = [{ ...live[0], image: 'nginx:2' }, { name: 'database', image: 'pg:15' }, live[2]];
    expect(matchOrigins(live, items, edit)).toEqual([0, 1, 2]);
  });

  it('calls an item new when nothing ties it to a live one, even at a free place', () => {
    expect(matchOrigins(live, [live[2], { name: '' }], edit)).toEqual([2, undefined]);
    expect(matchOrigins(live, [{ name: '' }], { ...edit, newItem: { name: '' } })).toEqual([
      undefined
    ]);
  });
});

describe('listModel', () => {
  it('shows each live item as kept, with the manifest value in editable cells and the page text elsewhere', () => {
    const rows = model(live);
    expect(rows.map(r => [r.id, r.state])).toEqual([
      ['o0', 'kept'],
      ['o1', 'kept'],
      ['o2', 'kept']
    ]);
    expect(rows[2].cells).toEqual({ Name: 'cache', Image: 'redis:7', State: 'Waiting' });
    expect(rows.every(r => r.changed.size === 0)).toBe(true);
  });

  it('marks an edited cell, and only that cell', () => {
    const rows = model(listEdit(live, model(live)[1], ['image'], 'pg:16'));
    expect(rows[1].cells.Image).toBe('pg:16');
    expect([...rows[1].changed]).toEqual(['Image']);
    expect(rows[1].cells.State).toBe('Running');
  });

  it('keeps a removed live item on screen as deleted, in its place, and restores it there', () => {
    const removed = listRemove(live, [model(live)[1]]);
    expect(removed.map(i => (i as { name: string }).name)).toEqual(['web', 'cache']);
    const rows = model(removed);
    expect(rows.map(r => [r.cells.Name, r.state])).toEqual([
      ['web', 'kept'],
      ['db', 'deleted'],
      ['cache', 'kept']
    ]);
    const back = listRestore(removed, live, [rows[1]], edit);
    expect(back).toEqual(live);
  });

  it('restores a deleted first and last item to their places', () => {
    const removed = listRemove(live, [model(live)[0], model(live)[2]]);
    const rows = model(removed);
    expect(rows.map(r => r.state)).toEqual(['deleted', 'kept', 'deleted']);
    expect(listRestore(removed, live, [rows[0], rows[2]], edit)).toEqual(live);
  });

  it('adds a new row from the template, marked changed in every cell', () => {
    const rows = model(listAdd(live, edit));
    const added = rows[3];
    expect(added.state).toBe('new');
    expect(added.id).toBe('n3');
    expect([...added.changed].sort()).toEqual(['Image', 'Name', 'State']);
    expect(added.cells.Name).toBe('');
  });

  it('leaves a row alone when it is locked', () => {
    const lockedEdit: OverviewTableEdit = { ...edit, lockedWhenItemHas: ['ports'] };
    const rows = listModel(table, lockedEdit, live, live).rows;
    expect(rows[0].locked).toBe(true);
    expect(rows[0].cells.Image).toBe('nginx:1');
    expect(listEdit(live, rows[0], ['image'], 'x')).toBe(live);
    expect(listRemove(live, [rows[0]])).toBe(live);
  });

  it('does not mistake a new item for a changed one after removals', () => {
    // live [web, db, cache]: remove web and db, then add -> [cache, new]
    const items = listAdd(listRemove(live, [model(live)[0], model(live)[1]]), edit);
    const rows = model(items);
    expect(rows.map(r => r.state)).toEqual(['deleted', 'deleted', 'kept', 'new']);
  });

  it('carries the link and the page text of columns that are not edited', () => {
    const linked: OverviewTable = {
      ...table,
      links: [[undefined, undefined, { kind: 'Pod', name: 'p' }], [], []]
    };
    const rows = listModel(linked, edit, live, live).rows;
    expect(rows[0].links.State).toEqual({ kind: 'Pod', name: 'p' });
  });
});

describe('mapModel', () => {
  const liveMap: Pairs = [
    ['app', 'web'],
    ['tier', 'front']
  ];

  it('shows kept pairs, changed values, new pairs and dropped pairs', () => {
    const draft: Pairs = [
      ['app', 'api'],
      ['team', 'core']
    ];
    const rows = mapModel(liveMap, draft).rows;
    expect(rows.map(r => [r.cells.Key, r.state])).toEqual([
      ['app', 'kept'],
      ['team', 'new'],
      ['tier', 'deleted']
    ]);
    expect([...rows[0].changed]).toEqual(['Value']);
    expect(rows[2].cells.Value).toBe('front');
  });

  it('edits a value, renames a key in place, and refuses an empty or taken key', () => {
    expect(mapEdit(liveMap, 'app', 'Value', 'api')).toEqual({
      pairs: [
        ['app', 'api'],
        ['tier', 'front']
      ]
    });
    expect(mapEdit(liveMap, 'app', 'Key', 'name')).toEqual({
      pairs: [
        ['name', 'web'],
        ['tier', 'front']
      ]
    });
    expect(mapEdit(liveMap, 'app', 'Key', ' ')).toEqual({ error: 'A key is required' });
    expect(mapEdit(liveMap, 'app', 'Key', 'tier')).toEqual({ error: 'tier is already there' });
  });

  it('removes, restores to the old place, adds one empty pair at a time, and writes REMOVE for an empty block', () => {
    const removed = mapRemove(liveMap, ['app']);
    expect(removed).toEqual([['tier', 'front']]);
    expect(mapRestore(removed, liveMap, ['app'])).toEqual(liveMap);
    const added = mapAdd(liveMap);
    expect(added[2]).toEqual(['', '']);
    expect(mapAdd(added)).toBe(added);
    expect(pairsValue([])).toBe(REMOVE);
    expect(pairsValue(liveMap)).toEqual({ app: 'web', tier: 'front' });
  });
});
