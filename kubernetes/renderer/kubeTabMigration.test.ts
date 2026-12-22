import { describe, expect, it } from 'vitest';
import {
  migrateList,
  migrateLogs,
  migrateObject,
  migrateOverview,
  migrateTool
} from './kubeTabMigration';

const pods = { group: '', version: 'v1', resource: 'pods' };
const pod = { ...pods, kind: 'Pod', name: 'p1', namespace: 'a' };
const saved = (fields: Record<string, unknown>) => ({ id: 't1', kubeClusterId: 'k1', ...fields });

describe('tabs saved with an isKube…Tab flag', () => {
  it('are claimed only by the kind their flag names', () => {
    expect(migrateOverview(saved({ isKubeOverviewTab: true }))).toEqual({ clusterId: 'k1' });
    expect(migrateOverview(saved({ isKubeListTab: true, kubeResource: pods }))).toBeUndefined();
    expect(migrateList(saved({ isKubeOverviewTab: true }))).toBeUndefined();
  });

  it('need a saved cluster that names one', () => {
    expect(migrateOverview(saved({ isKubeOverviewTab: true, kubeClusterId: '' }))).toBeUndefined();
    expect(migrateOverview(saved({ isKubeOverviewTab: true, kubeClusterId: 7 }))).toBeUndefined();
    expect(migrateOverview({ isKubeOverviewTab: true })).toBeUndefined();
  });

  it('rebuild an object from its parts and drop what does not belong to one', () => {
    expect(
      migrateObject(
        saved({ isKubeObjectTab: true, kubeObject: { ...pod, extra: 1 }, kubeView: 'yaml' })
      )
    ).toEqual({ clusterId: 'k1', object: pod, view: 'yaml' });
    // A view the page no longer has is left out, not kept.
    expect(
      migrateObject(saved({ isKubeObjectTab: true, kubeObject: pod, kubeView: 'graph' }))
    ).toEqual({
      clusterId: 'k1',
      object: pod
    });
  });

  it('leave a record whose object is not one unrestorable, and drop a wrong optional field', () => {
    for (const kubeObject of [
      'p1',
      { ...pod, name: 7 },
      { ...pod, version: undefined },
      { ...pod, group: null }
    ]) {
      expect(migrateObject(saved({ isKubeObjectTab: true, kubeObject }))).toBeUndefined();
    }
    expect(
      migrateLogs(saved({ isKubeLogsTab: true, kubeObject: { ...pod, version: 1 } }))
    ).toBeUndefined();
    expect(
      migrateObject(saved({ isKubeObjectTab: true, kubeObject: { ...pod, kind: 3 } }))
    ).toEqual({
      clusterId: 'k1',
      object: { ...pods, name: 'p1', namespace: 'a' }
    });
  });

  it('keep a log on its container', () => {
    expect(
      migrateLogs(saved({ isKubeLogsTab: true, kubeObject: pod, kubeContainer: 'api' }))
    ).toEqual({
      clusterId: 'k1',
      pod,
      container: 'api'
    });
  });

  it('never bring back a kubectl or terminal tool: a restart must not run a command', () => {
    expect(migrateTool(saved({ isKubeToolTab: true, kubeTool: 'kubectl' }))).toBeUndefined();
    expect(migrateTool(saved({ isKubeToolTab: true, kubeTool: 'terminal' }))).toBeUndefined();
    expect(migrateTool(saved({ isKubeToolTab: true, kubeTool: 'not-a-tool' }))).toBeUndefined();
  });

  it('keep the tool arguments that have the right shape and drop the rest', () => {
    const tool = migrateTool(
      saved({
        isKubeToolTab: true,
        kubeTool: 'helm',
        kubeToolArgs: {
          key: 'helm:n/r',
          release: { namespace: 'n', name: 'r' },
          clusterIds: 'bad',
          other: { clusterId: 7, ref: pod },
          selector: { namespace: 'n' },
          unknown: true
        }
      })
    );
    expect(tool).toEqual({
      clusterId: 'k1',
      tool: 'helm',
      args: { key: 'helm:n/r', release: { namespace: 'n', name: 'r' } }
    });
  });

  it('keep an application page and a list across clusters as they were', () => {
    const application = { namespace: 'prod', instance: 'web', labelSelector: 'app=web' };
    expect(
      migrateTool(
        saved({ isKubeToolTab: true, kubeTool: 'application', kubeToolArgs: { application } })
      )
    ).toEqual({ clusterId: 'k1', tool: 'application', args: { application } });
    expect(
      migrateTool(
        saved({
          isKubeToolTab: true,
          kubeTool: 'multi-list',
          kubeToolArgs: { resource: pods, clusterIds: ['k1', 'k2'] }
        })
      )
    ).toEqual({
      clusterId: 'k1',
      tool: 'multi-list',
      args: { resource: pods, clusterIds: ['k1', 'k2'] }
    });
  });
});
