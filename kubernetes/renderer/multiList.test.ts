import { describe, it, expect } from 'vitest';
import type { KubeObjectRef, KubeTableResult } from '@ext/kubernetes/shared/types';
import { filterMerged, initialMultiListClusters, mergeLists, sortMerged } from './multiList';

const info = {
  group: '',
  version: 'v1',
  resource: 'pods',
  kind: 'Pod',
  singular: 'pod',
  namespaced: true,
  verbs: [],
  shortNames: []
};
const ref = (name: string): KubeObjectRef => ({
  group: '',
  version: 'v1',
  resource: 'pods',
  name,
  namespace: 'a'
});
const table = (
  columns: Array<[string, number?]>,
  rows: Array<Array<string | number>>,
  more = false
): KubeTableResult => ({
  resource: info,
  columns: columns.map(([name, priority]) => ({ name, type: 'string', priority: priority ?? 0 })),
  rows,
  refs: rows.map((r, i) => ref(String(r[0] ?? i))),
  ...(more ? { continue: 'next' } : {})
});

describe('mergeLists', () => {
  it('joins columns by name, leaving a cluster’s missing ones empty', () => {
    const merged = mergeLists([
      {
        clusterId: 'a',
        clusterName: 'one',
        table: table([['Name'], ['Ready'], ['Age']], [['p1', '1/1', '3d']])
      },
      {
        clusterId: 'b',
        clusterName: 'two',
        table: table([['Name'], ['Status'], ['Age']], [['p2', 'Running', '1h']])
      }
    ]);
    expect(merged.columns).toEqual(['Name', 'Ready', 'Age', 'Status']);
    expect(
      merged.rows.map(r => [r.clusterName, r.cells.Name, r.cells.Ready, r.cells.Status])
    ).toEqual([
      ['one', 'p1', '1/1', undefined],
      ['two', 'p2', undefined, 'Running']
    ]);
  });

  it('leaves out wide columns, but keeps their cells reachable', () => {
    const merged = mergeLists([
      {
        clusterId: 'a',
        clusterName: 'one',
        table: table([['Name'], ['IP', 1]], [['p1', '10.0.0.1']])
      }
    ]);
    expect(merged.columns).toEqual(['Name']);
    expect(merged.rows[0].cells.IP).toBe('10.0.0.1');
  });

  it('keeps each row’s ref and cluster, so an action reads the right object', () => {
    const merged = mergeLists([
      { clusterId: 'a', clusterName: 'one', table: table([['Name']], [['p1'], ['p2']]) }
    ]);
    expect(merged.rows.map(r => [r.clusterId, r.ref.name])).toEqual([
      ['a', 'p1'],
      ['a', 'p2']
    ]);
  });

  it('says which clusters failed and which have more than a page', () => {
    const merged = mergeLists([
      { clusterId: 'a', clusterName: 'one', table: table([['Name']], [['p1']], true) },
      { clusterId: 'b', clusterName: 'two', error: 'forbidden' },
      { clusterId: 'c', clusterName: 'three' }
    ]);
    expect(merged.answered).toEqual([{ clusterId: 'a', clusterName: 'one', count: 1, more: true }]);
    expect(merged.failed).toEqual([
      { clusterId: 'b', clusterName: 'two', error: 'forbidden' },
      { clusterId: 'c', clusterName: 'three', error: 'No answer.' }
    ]);
  });

  it('is empty for no clusters', () => {
    expect(mergeLists([])).toEqual({ columns: [], rows: [], answered: [], failed: [] });
  });
});

describe('filterMerged and sortMerged', () => {
  const rows = mergeLists([
    {
      clusterId: 'a',
      clusterName: 'prod',
      table: table(
        [['Name'], ['Restarts']],
        [
          ['web', 10],
          ['api', 2]
        ]
      )
    },
    { clusterId: 'b', clusterName: 'stage', table: table([['Name'], ['Restarts']], [['web', 1]]) }
  ]).rows;

  it('filters on any cell or the cluster name', () => {
    expect(filterMerged(rows, 'web').length).toBe(2);
    expect(filterMerged(rows, 'web stage').map(r => r.clusterName)).toEqual(['stage']);
    expect(filterMerged(rows, '')).toBe(rows);
  });

  it('sorts numbers as numbers, text naturally, and by cluster; stable on ties', () => {
    expect(sortMerged(rows, 'Restarts', 'asc').map(r => r.cells.Restarts)).toEqual([1, 2, 10]);
    expect(sortMerged(rows, 'Restarts', 'desc').map(r => r.cells.Restarts)).toEqual([10, 2, 1]);
    expect(sortMerged(rows, 'Name', 'asc').map(r => `${r.clusterName}/${r.cells.Name}`)).toEqual([
      'prod/api',
      'prod/web',
      'stage/web'
    ]);
    expect(sortMerged(rows, 'cluster', 'desc').map(r => r.clusterName)).toEqual([
      'stage',
      'prod',
      'prod'
    ]);
  });
});

describe('initialMultiListClusters', () => {
  const clusters = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const connections = {
    a: { state: 'connected' },
    b: { state: 'connecting' },
    c: { state: 'connected' }
  };

  it('starts on every connected cluster', () => {
    expect(initialMultiListClusters(undefined, clusters, connections, 'a')).toEqual(['a', 'c']);
  });

  it('always includes the cluster it was opened from, even if it is not connected yet', () => {
    expect(initialMultiListClusters(undefined, clusters, connections, 'b')).toEqual([
      'b',
      'a',
      'c'
    ]);
    expect(initialMultiListClusters([], clusters, {}, 'b')).toEqual(['b']);
  });

  it('does not add an empty cluster id when it has no anchor', () => {
    expect(initialMultiListClusters(undefined, clusters, connections, '')).toEqual(
      initialMultiListClusters(undefined, clusters, connections, clusters[0].id).filter(Boolean)
    );
    expect(initialMultiListClusters(undefined, clusters, connections, '')).not.toContain('');
  });

  it('uses the clusters the tab was opened with, as given', () => {
    expect(initialMultiListClusters(['c', 'a'], clusters, connections, 'a')).toEqual(['c', 'a']);
  });
});
