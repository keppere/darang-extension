import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { KubeClient } from './KubeClient';
import { evaluateWhoCan } from './rbac';
import { FakeApiServer } from '../testing/fakeApiServer';
import type { KubeAccessCheck } from '@ext/kubernetes/shared/types';

const role = (kind: 'Role' | 'ClusterRole', name: string, rules: object[], namespace?: string) => ({
  kind,
  name,
  namespace,
  rules: rules as Record<string, unknown>[]
});
const binding = (
  kind: 'RoleBinding' | 'ClusterRoleBinding',
  name: string,
  roleKind: string,
  roleName: string,
  subjects: object[],
  namespace?: string
) => ({
  kind,
  name,
  namespace,
  roleKind,
  roleName,
  subjects: subjects as Record<string, unknown>[]
});

const getPods: KubeAccessCheck = { verb: 'get', group: '', resource: 'pods', namespace: 'shop' };
const rule = (over: object) => ({ verbs: ['get'], apiGroups: [''], resources: ['pods'], ...over });
const names = (list: ReturnType<typeof evaluateWhoCan>) =>
  list.filter(s => s.name !== 'system:masters').map(s => `${s.kind}:${s.name}`);

describe('evaluateWhoCan', () => {
  it('lists subjects of a ClusterRoleBinding for any namespace, and always system:masters', () => {
    const result = evaluateWhoCan(
      getPods,
      [role('ClusterRole', 'viewer', [rule({})])],
      [
        binding('ClusterRoleBinding', 'everyone', 'ClusterRole', 'viewer', [
          { kind: 'Group', name: 'devs' },
          { kind: 'ServiceAccount', name: 'ci', namespace: 'tools' }
        ])
      ]
    );
    expect(names(result)).toEqual(['Group:devs', 'ServiceAccount:ci']);
    expect(result.find(s => s.name === 'devs')?.via).toEqual([
      'ClusterRoleBinding everyone → ClusterRole viewer'
    ]);
    expect(result.some(s => s.name === 'system:masters')).toBe(true);
  });

  it('counts a RoleBinding only inside its own namespace', () => {
    const roles = [role('Role', 'reader', [rule({})], 'shop')];
    const bindings = [
      binding('RoleBinding', 'r', 'Role', 'reader', [{ kind: 'User', name: 'ann' }], 'shop')
    ];
    expect(names(evaluateWhoCan(getPods, roles, bindings))).toEqual(['User:ann']);
    expect(names(evaluateWhoCan({ ...getPods, namespace: 'other' }, roles, bindings))).toEqual([]);
    // Nor for a cluster-wide question.
    expect(names(evaluateWhoCan({ ...getPods, namespace: undefined }, roles, bindings))).toEqual(
      []
    );
  });

  it('lets a RoleBinding point at a ClusterRole, limited to its namespace', () => {
    const result = evaluateWhoCan(
      getPods,
      [role('ClusterRole', 'viewer', [rule({})])],
      [
        binding(
          'RoleBinding',
          'rb',
          'ClusterRole',
          'viewer',
          [{ kind: 'User', name: 'bo' }],
          'shop'
        )
      ]
    );
    expect(result.find(s => s.name === 'bo')?.via).toEqual([
      'RoleBinding shop/rb → ClusterRole viewer'
    ]);
  });

  it('understands wildcards, verbs, groups and subresources', () => {
    const grant = (r: object, check: Partial<KubeAccessCheck> = {}) =>
      names(
        evaluateWhoCan(
          { ...getPods, ...check },
          [role('ClusterRole', 'x', [r])],
          [binding('ClusterRoleBinding', 'b', 'ClusterRole', 'x', [{ kind: 'User', name: 'u' }])]
        )
      );
    expect(grant({ verbs: ['*'], apiGroups: ['*'], resources: ['*'] })).toEqual(['User:u']);
    expect(grant(rule({ verbs: ['list'] }))).toEqual([]);
    expect(grant(rule({ apiGroups: ['apps'] }))).toEqual([]);
    expect(grant(rule({ resources: ['pods/log'] }))).toEqual([]);
    expect(grant(rule({ resources: ['pods/log'] }), { subresource: 'log' })).toEqual(['User:u']);
    expect(grant(rule({ resources: ['*/log'] }), { subresource: 'log' })).toEqual(['User:u']);
    expect(grant({ nonResourceURLs: ['/healthz'], verbs: ['get'] })).toEqual([]);
  });

  it('says when a rule names specific objects, and drops that once anything grants the kind', () => {
    const roles = [
      role('ClusterRole', 'named', [rule({ resourceNames: ['a', 'b'] })]),
      role('ClusterRole', 'whole', [rule({})])
    ];
    const subject = [{ kind: 'User', name: 'u' }];
    const named = evaluateWhoCan(getPods, roles, [
      binding('ClusterRoleBinding', 'n', 'ClusterRole', 'named', subject)
    ]);
    expect(named.find(s => s.name === 'u')?.onlyNamed).toEqual(['a', 'b']);
    // A check about one object it names, and one it does not.
    const one = (name: string) =>
      names(
        evaluateWhoCan({ ...getPods, name }, roles, [
          binding('ClusterRoleBinding', 'n', 'ClusterRole', 'named', subject)
        ])
      );
    expect(one('a')).toEqual(['User:u']);
    expect(one('z')).toEqual([]);
    const both = evaluateWhoCan(getPods, roles, [
      binding('ClusterRoleBinding', 'n', 'ClusterRole', 'named', subject),
      binding('ClusterRoleBinding', 'w', 'ClusterRole', 'whole', subject)
    ]);
    expect(both.find(s => s.name === 'u')?.onlyNamed).toBeUndefined();
    expect(both.find(s => s.name === 'u')?.via).toHaveLength(2);
  });

  it('matches pods/* for a subresource, and a core check with no group', () => {
    const subject = [{ kind: 'User', name: 'u' }];
    const check = {
      verb: 'get',
      resource: 'pods',
      subresource: 'log',
      namespace: 'shop'
    } as KubeAccessCheck;
    expect(
      names(
        evaluateWhoCan(
          check,
          [role('ClusterRole', 'x', [rule({ resources: ['pods/*'] })])],
          [binding('ClusterRoleBinding', 'b', 'ClusterRole', 'x', subject)]
        )
      )
    ).toEqual(['User:u']);
  });

  it('puts a ServiceAccount with no namespace in the binding’s own', () => {
    const result = evaluateWhoCan(
      getPods,
      [role('ClusterRole', 'x', [rule({})])],
      [
        binding(
          'RoleBinding',
          'b',
          'ClusterRole',
          'x',
          [{ kind: 'ServiceAccount', name: 'app' }],
          'shop'
        )
      ]
    );
    expect(result.find(s => s.name === 'app')).toMatchObject({ namespace: 'shop' });
  });

  it('ignores a binding to a role that is gone', () => {
    expect(
      names(
        evaluateWhoCan(
          getPods,
          [],
          [
            binding('ClusterRoleBinding', 'b', 'ClusterRole', 'missing', [
              { kind: 'User', name: 'u' }
            ])
          ]
        )
      )
    ).toEqual([]);
  });
});

describe('RBAC reads against a cluster', () => {
  let server: FakeApiServer;
  let client: KubeClient;
  beforeEach(async () => {
    server = new FakeApiServer();
    await server.start();
    client = new KubeClient({ kubeconfig: server.kubeconfig() });
  });
  afterEach(async () => {
    client.close();
    await server.stop();
  });

  it('shows what the account may do in a namespace', async () => {
    const rules = await client.rbacRules('shop');
    expect(rules.rules).toEqual([
      { verbs: ['get', 'list'], apiGroups: [''], resources: ['pods'], resourceNames: [] }
    ]);
    expect(rules.nonResourceRules).toEqual([{ verbs: ['get'], urls: ['/healthz'] }]);
    expect(rules.incomplete).toBe(false);
    expect(server.rulesReviews).toEqual(['shop']);
    // Cluster-wide is asked about the default namespace, which the API requires.
    await client.rbacRules('');
    expect(server.rulesReviews.at(-1)).toBe('default');
    await expect(client.rbacRules('Not A Namespace')).rejects.toThrow(/not a namespace/);
  });

  it('answers who can from the cluster’s roles and bindings', async () => {
    const rbac = 'rbac.authorization.k8s.io';
    server.add(
      'clusterroles',
      {
        metadata: { name: 'viewer' },
        rules: [{ verbs: ['get'], apiGroups: [''], resources: ['pods'] }]
      },
      rbac
    );
    server.add(
      'clusterrolebindings',
      {
        metadata: { name: 'devs' },
        roleRef: { kind: 'ClusterRole', name: 'viewer' },
        subjects: [{ kind: 'Group', name: 'devs' }]
      },
      rbac
    );
    server.add(
      'rolebindings',
      {
        metadata: { name: 'ann-view', namespace: 'shop' },
        roleRef: { kind: 'ClusterRole', name: 'viewer' },
        subjects: [{ kind: 'User', name: 'ann' }]
      },
      rbac
    );
    const answer = await client.rbacWhoCan({
      verb: 'get',
      group: '',
      resource: 'pods',
      namespace: 'shop'
    });
    expect(answer.subjects.map(s => `${s.kind}:${s.name}`).sort()).toEqual([
      'Group:devs',
      'Group:system:masters',
      'User:ann'
    ]);
    expect(answer.warnings).toEqual([]);
  });

  it('says what it could not read instead of failing', async () => {
    const closed = new FakeApiServer({
      forbidden: ['/apis/rbac.authorization.k8s.io/v1/clusterroles']
    });
    await closed.start();
    const c = new KubeClient({ kubeconfig: closed.kubeconfig() });
    const answer = await c.rbacWhoCan({ verb: 'get', group: '', resource: 'pods' });
    expect(answer.warnings.join(' ')).toContain('cannot list cluster roles');
    c.close();
    await closed.stop();
  });

  it('answers a single check', async () => {
    expect(
      await client.rbacCan({ verb: 'get', group: '', resource: 'pods', namespace: 'shop' })
    ).toEqual({
      allowed: true
    });
    await expect(
      client.rbacCan({ verb: 'get; drop', group: '', resource: 'pods' })
    ).rejects.toThrow(/verb and a resource/);
  });
});
