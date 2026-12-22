// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/bridge/raw', () => ({
  rawApi: {
    connection: { list: vi.fn() },
    ssh: { list: vi.fn() },
    session: {
      loadTabs: vi.fn(() => Promise.resolve({ tabs: [], activeTabId: null })),
      saveTabs: vi.fn(() => Promise.resolve())
    }
  },
  invoke: vi.fn()
}));
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import { OBJECT_ACTION_ORDER, availableActions, type ObjectActionId } from './objectActions';

describe('availableActions', () => {
  it('returns empty list when ref is missing or null', () => {
    expect(availableActions()).toEqual([]);
    expect(availableActions(null)).toEqual([]);
  });

  describe('exact action order by kind', () => {
    const ids = (ref: KubeObjectRef, obj?: unknown) => availableActions(ref, obj).map(a => a.id);

    it('Pod: logs, shell, port-forward, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        name: 'web-pod',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['logs', 'shell', 'port-forward', 'edit', 'delete', 'refresh']);
    });

    it('Deployment: scale, restart, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'apps',
        version: 'v1',
        resource: 'deployments',
        kind: 'Deployment',
        name: 'web-deploy',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['scale', 'restart', 'edit', 'delete', 'refresh']);
    });

    it('StatefulSet: scale, restart, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'apps',
        version: 'v1',
        resource: 'statefulsets',
        kind: 'StatefulSet',
        name: 'redis-ss',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['scale', 'restart', 'edit', 'delete', 'refresh']);
    });

    it('DaemonSet: restart, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'apps',
        version: 'v1',
        resource: 'daemonsets',
        kind: 'DaemonSet',
        name: 'fluentd-ds',
        namespace: 'kube-system'
      };
      expect(ids(ref)).toEqual(['restart', 'edit', 'delete', 'refresh']);
    });

    it('ReplicaSet: scale, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'apps',
        version: 'v1',
        resource: 'replicasets',
        kind: 'ReplicaSet',
        name: 'web-rs',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['scale', 'edit', 'delete', 'refresh']);
    });

    it('Job: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'batch',
        version: 'v1',
        resource: 'jobs',
        kind: 'Job',
        name: 'migrate-job',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('CronJob: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'batch',
        version: 'v1',
        resource: 'cronjobs',
        kind: 'CronJob',
        name: 'backup-cron',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('Node: cordon, drain, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'nodes',
        kind: 'Node',
        name: 'worker-1'
      };
      expect(ids(ref)).toEqual(['cordon', 'drain', 'edit', 'delete', 'refresh']);
    });

    it('Service: port-forward, edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'services',
        kind: 'Service',
        name: 'api-svc',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['port-forward', 'edit', 'delete', 'refresh']);
    });

    it('ConfigMap: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'configmaps',
        kind: 'ConfigMap',
        name: 'app-config',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('Secret: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'secrets',
        kind: 'Secret',
        name: 'db-secret',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('Namespace: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'namespaces',
        kind: 'Namespace',
        name: 'prod'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('Custom resource: edit, delete, refresh', () => {
      const ref: KubeObjectRef = {
        group: 'postgresql.cnpg.io',
        version: 'v1',
        resource: 'clusters',
        kind: 'Cluster',
        name: 'pg-cluster',
        namespace: 'default'
      };
      expect(ids(ref)).toEqual(['edit', 'delete', 'refresh']);
    });

    it('preserves exact OBJECT_ACTION_ORDER across all kinds', () => {
      const sampleKinds: KubeObjectRef[] = [
        { group: '', version: 'v1', resource: 'pods', kind: 'Pod', name: 'p' },
        { group: 'apps', version: 'v1', resource: 'deployments', kind: 'Deployment', name: 'd' },
        { group: '', version: 'v1', resource: 'nodes', kind: 'Node', name: 'n' },
        { group: '', version: 'v1', resource: 'services', kind: 'Service', name: 's' }
      ];

      for (const ref of sampleKinds) {
        const actionIds = ids(ref);
        const orderIndices = actionIds.map(id => OBJECT_ACTION_ORDER.indexOf(id as ObjectActionId));
        for (let i = 1; i < orderIndices.length; i++) {
          expect(orderIndices[i]).toBeGreaterThan(orderIndices[i - 1]);
        }
      }
    });
  });

  describe('read-only cluster', () => {
    it('Pod that has finished: Shell is disabled with the reason, the rest still work', () => {
      const ref = {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        name: 'done',
        namespace: 'd'
      };
      const byId = (phase: string) =>
        new Map(
          availableActions(ref, { status: { phase } }, { readOnly: false }).map(a => [a.id, a])
        );
      for (const phase of ['Succeeded', 'Failed']) {
        const shell = byId(phase).get('shell');
        expect(shell?.disabled).toBe(true);
        expect(shell?.reason).toBe(
          'This pod has finished: there is no container to open a shell in'
        );
        expect(byId(phase).get('logs')?.disabled).toBe(false);
        expect(byId(phase).get('delete')?.disabled).toBe(false);
      }
      for (const phase of ['Running', 'Pending']) {
        expect(byId(phase).get('shell')?.disabled).toBe(false);
      }
      // No object read yet (the page is still loading): Shell is not blocked on a guess.
      expect(
        new Map(availableActions(ref, undefined, { readOnly: false }).map(a => [a.id, a])).get(
          'shell'
        )?.disabled
      ).toBe(false);
    });

    it('disables mutation actions with reason "This cluster is read-only"', () => {
      const podRef: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        name: 'web-pod',
        namespace: 'default'
      };
      const cluster = { readOnly: true };
      const actions = availableActions(podRef, undefined, cluster);

      const byId = new Map(actions.map(a => [a.id, a]));

      // Read actions are not disabled
      expect(byId.get('logs')?.disabled).toBe(false);
      expect(byId.get('logs')?.reason).toBeUndefined();
      expect(byId.get('port-forward')?.disabled).toBe(false);
      expect(byId.get('port-forward')?.reason).toBeUndefined();
      expect(byId.get('refresh')?.disabled).toBe(false);
      expect(byId.get('refresh')?.reason).toBeUndefined();

      // Mutation actions are disabled with reason
      expect(byId.get('shell')?.disabled).toBe(true);
      expect(byId.get('shell')?.reason).toBe('This cluster is read-only');
      expect(byId.get('edit')?.disabled).toBe(true);
      expect(byId.get('edit')?.reason).toBe('This cluster is read-only');
      expect(byId.get('delete')?.disabled).toBe(true);
      expect(byId.get('delete')?.reason).toBe('This cluster is read-only');
    });

    it('disables node mutation actions on read-only cluster', () => {
      const nodeRef: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'nodes',
        kind: 'Node',
        name: 'node-1'
      };
      const actions = availableActions(nodeRef, undefined, { readOnly: true });
      const byId = new Map(actions.map(a => [a.id, a]));

      expect(byId.get('cordon')?.disabled).toBe(true);
      expect(byId.get('cordon')?.reason).toBe('This cluster is read-only');
      expect(byId.get('drain')?.disabled).toBe(true);
      expect(byId.get('drain')?.reason).toBe('This cluster is read-only');
      expect(byId.get('edit')?.disabled).toBe(true);
      expect(byId.get('edit')?.reason).toBe('This cluster is read-only');
      expect(byId.get('delete')?.disabled).toBe(true);
      expect(byId.get('delete')?.reason).toBe('This cluster is read-only');
      expect(byId.get('refresh')?.disabled).toBe(false);
    });

    it('disables scale and restart on deployment on read-only cluster', () => {
      const deployRef: KubeObjectRef = {
        group: 'apps',
        version: 'v1',
        resource: 'deployments',
        kind: 'Deployment',
        name: 'deploy-1',
        namespace: 'default'
      };
      const actions = availableActions(deployRef, undefined, { readOnly: true });
      const byId = new Map(actions.map(a => [a.id, a]));

      expect(byId.get('scale')?.disabled).toBe(true);
      expect(byId.get('scale')?.reason).toBe('This cluster is read-only');
      expect(byId.get('restart')?.disabled).toBe(true);
      expect(byId.get('restart')?.reason).toBe('This cluster is read-only');
    });
  });

  describe('Secret edit', () => {
    it('disables edit on writable cluster with Secret-specific reason', () => {
      const secretRef: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'secrets',
        kind: 'Secret',
        name: 'my-secret',
        namespace: 'default'
      };
      const actions = availableActions(secretRef, undefined, { readOnly: false });
      const editAction = actions.find(a => a.id === 'edit');
      const deleteAction = actions.find(a => a.id === 'delete');

      expect(editAction?.disabled).toBe(true);
      expect(editAction?.reason).toBe(
        "A Secret's values are never shown, so it cannot be edited here"
      );
      expect(deleteAction?.disabled).toBe(false);
      expect(deleteAction?.reason).toBeUndefined();
    });

    it('disables edit on read-only cluster with read-only reason', () => {
      const secretRef: KubeObjectRef = {
        group: '',
        version: 'v1',
        resource: 'secrets',
        kind: 'Secret',
        name: 'my-secret',
        namespace: 'default'
      };
      const actions = availableActions(secretRef, undefined, { readOnly: true });
      const editAction = actions.find(a => a.id === 'edit');

      expect(editAction?.disabled).toBe(true);
      expect(editAction?.reason).toBe('This cluster is read-only');
    });
  });

  describe('Cordon vs Uncordon', () => {
    const nodeRef: KubeObjectRef = {
      group: '',
      version: 'v1',
      resource: 'nodes',
      kind: 'Node',
      name: 'node-1'
    };

    it('shows Cordon when spec.unschedulable is false or undefined', () => {
      const actions1 = availableActions(nodeRef, { spec: { unschedulable: false } });
      const cordon1 = actions1.find(a => a.id === 'cordon');
      expect(cordon1?.label).toBe('Cordon');

      const actions2 = availableActions(nodeRef, { spec: {} });
      const cordon2 = actions2.find(a => a.id === 'cordon');
      expect(cordon2?.label).toBe('Cordon');

      const actions3 = availableActions(nodeRef, undefined);
      const cordon3 = actions3.find(a => a.id === 'cordon');
      expect(cordon3?.label).toBe('Cordon');
    });

    it('shows Uncordon when spec.unschedulable is true', () => {
      const actions = availableActions(nodeRef, { spec: { unschedulable: true } });
      const cordon = actions.find(a => a.id === 'cordon');
      expect(cordon?.label).toBe('Uncordon');
    });
  });
});
