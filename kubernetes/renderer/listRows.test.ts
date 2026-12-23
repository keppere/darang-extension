import { describe, it, expect } from 'vitest';
import type {
  KubeCell,
  KubeObjectRef,
  KubeTableResult,
  KubeWatchEvent
} from '@ext/kubernetes/shared/types';
import type { KubeColumnSpec } from './columns';
import type { KubeObject } from './columns/types';
import { columnsFor } from './columns';
import {
  appendPage,
  applyWatchEvents,
  displayOrder,
  fromTable,
  gridRowKey,
  retryDelay,
  suggestedWidths,
  toGrid,
  type ListData
} from './listRows';

const ref = (name: string, namespace = 'a', uid = `uid-${namespace}-${name}`): KubeObjectRef => ({
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  name,
  namespace,
  uid
});

const table = (rows: Array<[string, string, string?]>): KubeTableResult => ({
  resource: {
    group: '',
    version: 'v1',
    resource: 'pods',
    kind: 'Pod',
    singular: 'pod',
    namespaced: true,
    verbs: [],
    shortNames: []
  },
  columns: [
    { name: 'Name', type: 'string', priority: 0 },
    { name: 'Age', type: 'string', priority: 0 },
    { name: 'Node', type: 'string', priority: 1 }
  ],
  rows: rows.map(([name, age, node]) => [name, age, node ?? null]),
  refs: rows.map(([name]) => ref(name))
});

describe('applyWatchEvents', () => {
  const list = fromTable(
    table([
      ['p1', '1d'],
      ['p2', '2d']
    ])
  );
  const event = (
    type: KubeWatchEvent['type'],
    name: string,
    age: string,
    namespace = 'a'
  ): KubeWatchEvent => ({
    type,
    ref: ref(name, namespace),
    row: [name, age, null]
  });

  it('replaces a modified row where it was, appends a new one, and drops a deleted one', () => {
    const next = applyWatchEvents(list, [
      event('MODIFIED', 'p1', '2d'),
      event('ADDED', 'p3', '1s'),
      event('DELETED', 'p2', '')
    ]);
    expect(next.rows.map(r => [r[0], r[1]])).toEqual([
      ['p1', '2d'],
      ['p3', '1s']
    ]);
    expect(next.refs.map(r => r.name)).toEqual(['p1', 'p3']);
  });

  it('is not fooled by a same-named object in another namespace', () => {
    const next = applyWatchEvents(list, [event('ADDED', 'p1', '1s', 'b')]);
    expect(next.refs.map(r => `${r.namespace}/${r.name}`)).toEqual(['a/p1', 'a/p2', 'b/p1']);
  });

  it('treats an added object it already has as a change, so a reconnect does not duplicate rows', () => {
    const next = applyWatchEvents(list, [event('ADDED', 'p1', '3d')]);
    expect(next.rows).toHaveLength(2);
    expect(next.rows[0][1]).toBe('3d');
  });

  it('ignores a delete of something it never had, and returns the same list for no events', () => {
    expect(applyWatchEvents(list, [event('DELETED', 'ghost', '')]).rows).toHaveLength(2);
    expect(applyWatchEvents(list, [])).toBe(list);
  });

  it('keeps objects index-aligned with rows and refs, keeping old object if event has none', () => {
    const obj1 = { metadata: { name: 'p1', uid: 'uid-a-p1' }, spec: { v: 1 } };
    const obj2 = { metadata: { name: 'p2', uid: 'uid-a-p2' }, spec: { v: 2 } };
    const listWithObjects = { ...list, objects: [obj1, obj2] };

    const next = applyWatchEvents(listWithObjects, [
      { ...event('MODIFIED', 'p1', '2d'), object: undefined },
      { ...event('DELETED', 'p2', ''), object: undefined },
      {
        ...event('ADDED', 'p3', '1s'),
        object: { metadata: { name: 'p3', uid: 'uid-a-p3' }, spec: { v: 3 } }
      }
    ]);

    expect(next.rows.map(r => r[0])).toEqual(['p1', 'p3']);
    expect(next.refs.map(r => r.name)).toEqual(['p1', 'p3']);
    expect(next.objects).toHaveLength(2);
    // p1 keeps the old object because event had none
    expect(next.objects?.[0]).toBe(obj1);
    expect(next.objects?.[1]).toEqual({
      metadata: { name: 'p3', uid: 'uid-a-p3' },
      spec: { v: 3 }
    });
  });

  it('replaces the object when modified event carries a new object', () => {
    const obj1 = { metadata: { name: 'p1', uid: 'uid-a-p1' }, spec: { v: 1 } };
    const newObj1 = { metadata: { name: 'p1', uid: 'uid-a-p1' }, spec: { v: 10 } };
    const listWithObjects = { ...list, objects: [obj1, { metadata: { name: 'p2' } }] };

    const next = applyWatchEvents(listWithObjects, [
      { ...event('MODIFIED', 'p1', '5d'), object: newObj1 }
    ]);
    expect(next.objects?.[0]).toBe(newObj1);
  });
});

describe('appendPage', () => {
  it('puts the next page after the rows already there and takes its paging', () => {
    const first = { ...fromTable(table([['p1', '1d']])), continue: 'next' };
    const page = { ...table([['p2', '2d']]), continue: undefined, remaining: 0 };
    const next = appendPage(first, page);
    expect(next.rows.map(r => r[0])).toEqual(['p1', 'p2']);
    expect(next.continue).toBeUndefined();
  });

  it('keeps objects aligned when appending page with objects', () => {
    const obj1 = { metadata: { name: 'p1' } };
    const obj2 = { metadata: { name: 'p2' } };
    const first = { ...fromTable(table([['p1', '1d']])), objects: [obj1], continue: 'next' };
    const page = { ...table([['p2', '2d']]), objects: [obj2] };
    const next = appendPage(first, page);
    expect(next.objects).toEqual([obj1, obj2]);
  });
});

describe('toGrid', () => {
  it('turns the table into named rows showing all columns', () => {
    const grid = toGrid(fromTable(table([['p1', '1d', 'n1']])), false);
    expect(grid.fields.map(f => f.name)).toEqual(['Name', 'Age', 'Node']);
    expect(grid.rows[0]).toEqual({ Name: 'p1', Age: '1d', Node: 'n1' });
  });

  it('adds a Namespace column when looking across namespaces, since the server printed none', () => {
    const grid = toGrid(fromTable(table([['p1', '1d']])), true);
    expect(grid.fields[0].name).toBe('Namespace');
    expect(grid.rows[0].Namespace).toBe('a');
  });

  it('does not add a second Namespace column when the table has one', () => {
    const t = table([['p1', '1d']]);
    t.columns.unshift({ name: 'Namespace', type: 'string', priority: 0 });
    t.rows[0].unshift('a');
    expect(toGrid(fromTable(t), true).fields.filter(f => f.name === 'Namespace')).toHaveLength(1);
  });

  it('keeps two columns of the same name apart', () => {
    const t = table([['p1', '1d']]);
    t.columns.push({ name: 'Age', type: 'string', priority: 0 });
    t.rows[0].push('9d');
    expect(toGrid(fromTable(t), false).fields.map(f => f.name)).toContain('Age 2');
  });
});

/** One field of a nested section of a test object (`metadata.name`), as the cell a column spec returns. */
const at = (obj: KubeObject, section: string, key: string): KubeCell | undefined =>
  (obj[section] as Record<string, KubeCell> | undefined)?.[key];

describe('toGrid with specs: empty cells', () => {
  const specs: KubeColumnSpec[] = [
    { header: 'Name', value: obj => at(obj, 'metadata', 'name') ?? null },
    { header: 'Node', value: () => null },
    { header: 'Restarts', type: 'number', value: () => null },
    { header: 'CPU', type: 'cpu', value: () => null }
  ];

  it('prints a dash for an empty text cell and N/A for a metric that has not arrived, as benPocket does', () => {
    const l: ListData = {
      ...fromTable(table([['p1', '1d']])),
      objects: [{ metadata: { name: 'p1' } }]
    };
    const grid = toGrid(l, false, specs, { now: 0 });
    expect(grid.rows[0]).toEqual({ Name: 'p1', Node: '—', Restarts: null, CPU: 'N/A' });
  });
});

describe('toGrid with specs', () => {
  const specs: KubeColumnSpec[] = [
    { header: 'Name', value: obj => at(obj, 'metadata', 'name') ?? null },
    { header: 'Restarts', type: 'number', value: obj => at(obj, 'status', 'restarts') ?? 0 },
    { header: 'Age', type: 'age', value: obj => at(obj, 'metadata', 'creationTimestamp') ?? null },
    { header: 'CPU', type: 'cpu', value: () => null },
    { header: 'Memory', type: 'memory', value: () => null }
  ];

  it('builds grid from specs in order, with Namespace in front if cross-namespace', () => {
    const now = new Date('2026-10-31T12:00:00Z').getTime();
    const l: ListData = {
      ...fromTable(table([['p1', '1d']])),
      objects: [
        {
          metadata: { name: 'p1', creationTimestamp: '2026-10-31T11:55:00Z' },
          status: { restarts: 3 }
        }
      ]
    };
    const metrics = new Map([
      ['a/p1', { namespace: 'a', name: 'p1', cpuMilli: 250, memoryBytes: 52428800 }]
    ]);

    const grid = toGrid(l, true, specs, { now, metrics });
    expect(grid.fields.map(f => f.name)).toEqual([
      'Namespace',
      'Name',
      'Restarts',
      'Age',
      'CPU',
      'Memory'
    ]);
    expect(grid.fields.find(f => f.name === 'Restarts')?.type).toBe('number');
    expect(grid.rows[0]).toEqual({
      Namespace: 'a',
      Name: 'p1',
      Restarts: 3,
      Age: '2026-10-31T11:55:00Z',
      CPU: '250m',
      Memory: '50Mi'
    });
  });

  it('keeps an age as its timestamp: the grid counts it, so a rebuilt row never shows a stale age', () => {
    const l: ListData = {
      ...fromTable(table([['p1', '']])),
      objects: [{ metadata: { name: 'p1', creationTimestamp: '2026-10-31T11:55:00Z' } }]
    };
    const ageSpecs: KubeColumnSpec[] = [
      { header: 'Name', value: obj => at(obj, 'metadata', 'name') ?? null },
      { header: 'Age', type: 'age', value: obj => at(obj, 'metadata', 'creationTimestamp') ?? null }
    ];
    const grid = toGrid(l, false, ageSpecs, { now: 0 });
    expect(grid.rows[0].Age).toBe('2026-10-31T11:55:00Z');
    expect(grid.fields.find(f => f.name === 'Age')?.cellKind).toBe('age');
  });

  it('marks status, link and Namespace columns, and carries the link targets of each row', () => {
    const l: ListData = {
      ...fromTable(table([['p1', '']])),
      refs: [
        { group: '', version: 'v1', resource: 'pods', kind: 'Pod', name: 'p1', namespace: 'a' }
      ],
      objects: [{ metadata: { name: 'p1', namespace: 'a', uid: 'u-1' }, spec: { nodeName: 'n1' } }]
    };
    const kindSpecs: KubeColumnSpec[] = [
      { header: 'Name', value: obj => at(obj, 'metadata', 'name') ?? null },
      { header: 'Namespace', value: obj => at(obj, 'metadata', 'namespace') ?? null },
      { header: 'Status', type: 'status', value: () => 'Running' },
      {
        header: 'Node',
        value: obj => at(obj, 'spec', 'nodeName') ?? null,
        link: obj => ({ kind: 'Node', name: String(at(obj, 'spec', 'nodeName')) })
      }
    ];
    const grid = toGrid(l, false, kindSpecs, { now: 0 });
    const kinds = Object.fromEntries(grid.fields.map(f => [f.name, f.cellKind]));
    expect(kinds).toEqual({ Name: 'link', Namespace: 'link', Status: 'status', Node: 'link' });
    expect(grid.links[0]).toEqual({
      // The Name column opens the row's own object, exactly as the list knows it.
      Name: { kind: 'Pod', name: 'p1', namespace: 'a', ref: l.refs[0] },
      Namespace: { kind: 'Namespace', name: 'a' },
      Node: { kind: 'Node', name: 'n1' }
    });
    expect(gridRowKey(grid.rows[0], 0)).toBe('u-1');
    // The key is not a cell: it never shows, sorts, copies or exports.
    expect(Object.keys(grid.rows[0])).not.toContain('u-1');
    expect(JSON.stringify(grid.rows[0])).not.toContain('u-1');
  });

  it('links the Namespace column the grid adds when looking across namespaces', () => {
    const l: ListData = {
      ...fromTable(table([['p1', '']])),
      refs: [
        {
          group: '',
          version: 'v1',
          resource: 'pods',
          kind: 'Pod',
          name: 'p1',
          namespace: 'kube-system'
        }
      ],
      objects: [{ metadata: { name: 'p1', uid: 'u-1' } }]
    };
    const grid = toGrid(l, true, [{ header: 'Name', value: () => 'p1' }], { now: 0 });
    expect(grid.fields[0]).toMatchObject({ name: 'Namespace', cellKind: 'link' });
    expect(grid.links[0]).toMatchObject({ Namespace: { kind: 'Namespace', name: 'kube-system' } });
  });

  it('leaves a cell without a target as text: no link for a row that has none', () => {
    const l: ListData = {
      ...fromTable(table([['p1', '']])),
      refs: [
        { group: '', version: 'v1', resource: 'pods', kind: 'Pod', name: 'p1', namespace: 'a' }
      ],
      objects: [{ metadata: { name: 'p1' }, spec: {} }]
    };
    const grid = toGrid(
      l,
      false,
      [
        { header: 'Label', value: () => 'p1' },
        { header: 'Node', value: () => null, link: () => null }
      ],
      { now: 0 }
    );
    expect(grid.links[0]).toBeUndefined();
  });

  it('links the Name column of a kind without specs (a custom resource) to its own object', () => {
    const cr: KubeObjectRef = {
      group: 'example.com',
      version: 'v1',
      resource: 'widgets',
      kind: 'Widget',
      name: 'w1',
      namespace: 'a'
    };
    const l: ListData = {
      columns: [
        { name: 'Name', type: 'string' },
        { name: 'Age', type: 'string' }
      ] as ListData['columns'],
      rows: [['w1', '5m']],
      refs: [cr]
    };
    const grid = toGrid(l, false);
    expect(grid.fields.find(f => f.name === 'Name')?.cellKind).toBe('link');
    expect(grid.links[0]?.Name?.ref).toEqual(cr);
  });

  it('falls back to server columns when list came back without objects', () => {
    const l = fromTable(table([['p1', '1d', 'n1']])); // no objects
    const grid = toGrid(l, false, specs);
    expect(grid.fields.map(f => f.name)).toEqual(['Name', 'Age', 'Node']);
    expect(grid.rows[0]).toEqual({ Name: 'p1', Age: '1d', Node: 'n1' });
  });

  it('sorts numeric columns numerically in displayOrder', () => {
    const now = Date.now();
    const l: ListData = {
      ...fromTable(
        table([
          ['p1', ''],
          ['p2', ''],
          ['p3', '']
        ])
      ),
      objects: [
        { metadata: { name: 'p1' }, status: { count: 10 } },
        { metadata: { name: 'p2' }, status: { count: 2 } },
        { metadata: { name: 'p3' }, status: { count: 1 } }
      ]
    };
    const countSpecs: KubeColumnSpec[] = [
      { header: 'Name', value: obj => at(obj, 'metadata', 'name') ?? null },
      { header: 'Count', type: 'number', value: obj => at(obj, 'status', 'count') ?? null }
    ];
    const grid = toGrid(l, false, countSpecs, { now });
    const asc = displayOrder(grid, '', { column: 'Count', direction: 'ASC' });
    expect(asc).toEqual([2, 1, 0]); // 1, 2, 10
  });
});

describe('displayOrder', () => {
  const grid = toGrid(
    fromTable(
      table([
        ['b', '2d'],
        ['a', '10m'],
        ['c', '3h'],
        ['d', '']
      ])
    ),
    false
  );

  it('keeps the order it came in with nothing to do', () => {
    expect(displayOrder(grid, '', null)).toEqual([0, 1, 2, 3]);
  });

  it('filters by every word, anywhere in the row', () => {
    expect(displayOrder(grid, 'c 3h', null)).toEqual([2]);
    expect(displayOrder(grid, 'zz', null)).toEqual([]);
  });

  it('sorts text naturally, in either direction', () => {
    expect(displayOrder(grid, '', { column: 'Name', direction: 'ASC' })).toEqual([1, 0, 2, 3]);
    expect(displayOrder(grid, '', { column: 'Name', direction: 'DESC' })).toEqual([3, 2, 0, 1]);
  });

  it('sorts an age by how old it is, not as text, with an empty one last either way', () => {
    expect(displayOrder(grid, '', { column: 'Age', direction: 'ASC' })).toEqual([1, 2, 0, 3]);
    expect(displayOrder(grid, '', { column: 'Age', direction: 'DESC' })).toEqual([0, 2, 1, 3]);
  });
});

describe('review regressions', () => {
  const grid = (values: unknown[]) =>
    ({
      fields: [{ name: 'V', type: 'string' }],
      rows: values.map(v => ({ V: v }))
    }) as unknown as Parameters<typeof displayOrder>[0];

  it('sorts mixed empties the same both ways round', () => {
    const asc = displayOrder(grid(['b', null, 'a', '', undefined]), '', {
      column: 'V',
      direction: 'ASC'
    });
    const desc = displayOrder(grid(['b', null, 'a', '', undefined]), '', {
      column: 'V',
      direction: 'DESC'
    });
    expect(asc.slice(0, 2)).toEqual([2, 0]);
    expect(desc.slice(0, 2)).toEqual([0, 2]);
  });

  it('matches an object whose uid only one side knows by where it lives', () => {
    const list = fromTable(table([['p', '1m']]));
    const noUid = { ...ref('p', 'a'), uid: undefined };
    const next = applyWatchEvents(list, [{ type: 'MODIFIED', ref: noUid, row: ['p', '2m', ''] }]);
    expect(next.rows).toHaveLength(1);
    expect(next.rows[0][1]).toBe('2m');
  });

  it('keeps the newest resourceVersion when a page is added', () => {
    const list = { ...fromTable(table([['p', '1m']])), resourceVersion: '5' };
    expect(
      appendPage(list, { ...table([['q', '1m']]), resourceVersion: '9' }).resourceVersion
    ).toBe('9');
    expect(appendPage(list, table([['q', '1m']])).resourceVersion).toBe('5');
  });
});

describe('retryDelay', () => {
  it('backs off, caps the wait, and gives up so the user is asked to Refresh', () => {
    expect(retryDelay(0)).toBe(2000);
    expect(retryDelay(1)).toBe(4000);
    expect(retryDelay(3)).toBe(16_000);
    expect(retryDelay(4)).toBe(30_000);
    expect(retryDelay(7)).toBe(30_000);
    expect(retryDelay(8)).toBeNull();
  });
});

describe('suggestedWidths', () => {
  const fields = [
    { name: 'Name', type: 'text', nullable: true },
    { name: 'Status', type: 'text', nullable: true }
  ];

  it('makes the name column wide enough for the longest name, so replicas can be told apart', () => {
    const widths = suggestedWidths({
      fields,
      rows: [
        { Name: 'web-6789f69957-86gjq', Status: 'Running' },
        { Name: 'web-6789f69957-pkf7j', Status: 'Running' }
      ]
    });
    expect(widths.Name).toBeGreaterThanOrEqual(20 * 8);
    expect(widths.Status).toBe(156);
  });

  it('keeps a very long value from taking the whole screen', () => {
    const widths = suggestedWidths({
      fields,
      rows: [{ Name: 'x'.repeat(500), Status: null }]
    });
    expect(widths.Name).toBe(220);
  });

  it('reserves at least 156 px for Status even when the list only holds Running pods', () => {
    const widths = suggestedWidths({
      fields: [{ name: 'Status', type: 'text', nullable: true, cellKind: 'status' }],
      rows: [{ Status: 'Running' }, { Status: 'Running' }]
    });
    expect(widths.Status).toBeGreaterThanOrEqual(156);
  });

  it('measures age columns with at least 7 characters so 6-character ages are not clipped', () => {
    const widths = suggestedWidths({
      fields: [
        { name: 'Age', type: 'text', nullable: true, cellKind: 'age' },
        { name: 'Last Seen', type: 'text', nullable: true, cellKind: 'age' }
      ],
      rows: [{ Age: '2026-11-04T12:00:00Z', 'Last Seen': '2026-11-04T12:00:00Z' }]
    });
    // A 6-character age like '3h 12m' needs 6 * 8 + 20 = 68 px; 7 characters gives 76 px
    expect(widths.Age).toBeGreaterThanOrEqual(76);
    expect(widths['Last Seen']).toBeGreaterThanOrEqual(76);
  });

  it('suggests Pods widths where every header is readable, Status ends inside a 1500 px window and stored widths are kept', () => {
    const podSpecs = columnsFor('', 'pods')!;
    expect(podSpecs).toBeDefined();

    const typicalPod = {
      metadata: {
        name: 'coredns-6789f69957-86gjq-40characters-long-pod',
        namespace: 'kube-system',
        creationTimestamp: '2026-11-01T12:00:00Z',
        ownerReferences: [{ kind: 'ReplicaSet', name: 'coredns-6789f69957' }]
      },
      spec: {
        nodeName: 'k3s-agent-1'
      },
      status: {
        phase: 'Running',
        qosClass: 'Burstable',
        containerStatuses: [
          {
            name: 'coredns',
            ready: false,
            restartCount: 3,
            state: { waiting: { reason: 'CrashLoopBackOff' } }
          }
        ]
      }
    };

    const metrics = new Map([
      [
        'kube-system/coredns-6789f69957-86gjq-40characters-long-pod',
        {
          namespace: 'kube-system',
          name: 'coredns-6789f69957-86gjq-40characters-long-pod',
          cpuMilli: 25,
          memoryBytes: 52428800
        }
      ]
    ]);

    const list: ListData = {
      columns: [],
      rows: [['']],
      refs: [ref('coredns-6789f69957-86gjq-40characters-long-pod', 'kube-system')],
      objects: [typicalPod]
    };

    const grid = toGrid(list, false, podSpecs, {
      now: Date.parse('2026-11-04T12:00:00Z'),
      metrics
    });
    const widths = suggestedWidths(grid);

    // 1. Every header is readable whole (text plus its icon and menu button), never `Namespac` or `C`
    for (const [name, width] of Object.entries(widths)) {
      expect(width, name).toBeGreaterThanOrEqual(Math.ceil(name.length * 7.5) + 52);
    }
    // 2. Whole headers cost width: the eleven columns need about 1 600 px, more than a 1500 px window shows. That is why Status sits
    //    next to Name (see the Pods column spec): whatever the window, Status ends early and the scroll bar only ever hides Age.
    const names = Object.keys(widths);
    const throughStatus = names
      .slice(0, names.indexOf('Status') + 1)
      .reduce((sum, name) => sum + widths[name], 60);
    expect(throughStatus).toBeLessThanOrEqual(520);
    expect(names.indexOf('Status')).toBeLessThanOrEqual(2);

    // 3. Status is wide enough for CrashLoopBackOff and not capped below its longest status word
    expect(widths.Status).toBeGreaterThanOrEqual(148);

    // 4. Name is capped up to 220 px
    expect(widths.Name).toBeLessThanOrEqual(220);

    // 5. Stored width is not overridden when provided
    const withStored = suggestedWidths(grid, { Name: 310, Status: 200 });
    expect(withStored.Name).toBe(310);
    expect(withStored.Status).toBe(200);
  });

  it('sizes Nodes, Events and Jobs lists without clipping Status/Ready/Conditions-type columns', () => {
    // ── Nodes ──
    const nodeSpecs = columnsFor('', 'nodes')!;
    expect(nodeSpecs).toBeDefined();
    const typicalNode = {
      metadata: {
        name: 'k3s-agent-pool-worker-node-1',
        creationTimestamp: '2026-11-01T12:00:00Z',
        labels: { 'node-role.kubernetes.io/worker': 'true' }
      },
      status: {
        capacity: { 'ephemeral-storage': '20Gi' },
        nodeInfo: { kubeletVersion: 'v1.30.4+k3s1' },
        conditions: [{ type: 'Ready', status: 'True' }]
      }
    };
    const nodeGrid = toGrid(
      {
        columns: [],
        rows: [['']],
        refs: [
          {
            group: '',
            version: 'v1',
            resource: 'nodes',
            kind: 'Node',
            name: 'k3s-agent-pool-worker-node-1'
          }
        ],
        objects: [typicalNode]
      },
      false,
      nodeSpecs,
      { now: Date.parse('2026-11-04T12:00:00Z') }
    );
    const nodeWidths = suggestedWidths(nodeGrid);
    // Conditions should not be clipped (fits "Ready")
    expect(nodeWidths.Conditions).toBeGreaterThanOrEqual(100);

    // ── Events ──
    const eventSpecs = columnsFor('', 'events')!;
    expect(eventSpecs).toBeDefined();
    const typicalEvent = {
      type: 'Warning',
      message: 'Back-off restarting failed container web in pod coredns-6789f69957-86gjq',
      metadata: { namespace: 'kube-system', creationTimestamp: '2026-11-01T12:00:00Z' },
      involvedObject: {
        kind: 'Pod',
        name: 'coredns-6789f69957-86gjq',
        namespace: 'kube-system'
      },
      source: { component: 'kubelet' },
      count: 14,
      lastTimestamp: '2026-11-04T11:59:00Z'
    };
    const eventGrid = toGrid(
      {
        columns: [],
        rows: [['']],
        refs: [
          {
            group: '',
            version: 'v1',
            resource: 'events',
            kind: 'Event',
            name: 'ev-1',
            namespace: 'kube-system'
          }
        ],
        objects: [typicalEvent]
      },
      false,
      eventSpecs,
      { now: Date.parse('2026-11-04T12:00:00Z') }
    );
    const eventWidths = suggestedWidths(eventGrid);
    // Type column (status type) fits "Warning"
    expect(eventWidths.Type).toBeGreaterThanOrEqual(76);

    // ── Jobs ──
    const jobSpecs = columnsFor('batch', 'jobs')!;
    expect(jobSpecs).toBeDefined();
    const typicalJob = {
      metadata: {
        name: 'db-migrate-20261104',
        namespace: 'default',
        creationTimestamp: '2026-11-01T12:00:00Z'
      },
      spec: { completions: 1 },
      status: { succeeded: 1, conditions: [{ type: 'Complete', status: 'True' }] }
    };
    const jobGrid = toGrid(
      {
        columns: [],
        rows: [['']],
        refs: [
          {
            group: 'batch',
            version: 'v1',
            resource: 'jobs',
            kind: 'Job',
            name: 'db-migrate-20261104',
            namespace: 'default'
          }
        ],
        objects: [typicalJob]
      },
      false,
      jobSpecs,
      { now: Date.parse('2026-11-04T12:00:00Z') }
    );
    const jobWidths = suggestedWidths(jobGrid);
    // Conditions column fits "Complete"
    expect(jobWidths.Conditions).toBeGreaterThanOrEqual(100);
  });
});
