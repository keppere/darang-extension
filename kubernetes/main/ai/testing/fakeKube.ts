// The assistant's cluster access, faked in full, for the tests of the tools built on it.
import { vi } from 'vitest';
import type { KubeWriteAction } from '@ext/kubernetes/shared/types';
import { remoteWorld } from '@host/main/testing/aiHarness';
import type {
  KubeAccess,
  KubeListResult,
  KubeWriteDescription,
  KubeWriteOutcome
} from '../kubeAccess';

const listing = (over: Partial<KubeListResult> = {}): KubeListResult => ({
  resource: { group: '', version: 'v1', resource: 'pods', kind: 'Pod', namespaced: true },
  columns: ['Name', 'Ready', 'Status'],
  items: [
    { name: 'api-1', namespace: 'prod', cells: ['api-1', '1/1', 'Running'] },
    { name: 'api-2', namespace: 'prod', cells: ['api-2', '0/1', 'CrashLoopBackOff'] }
  ],
  truncated: false,
  ...over
});

export const describeOf = (
  action: KubeWriteAction,
  over: Partial<KubeWriteDescription> = {}
): KubeWriteDescription => {
  const dryRun =
    (action.type === 'apply' || action.type === 'create' || action.type === 'helm-rollback') &&
    action.dryRun;
  return {
    op: action.type,
    dryRun,
    targets: ['deployment.apps prod/api'],
    summary: `${action.type} deployment.apps prod/api`,
    confirm: {},
    ...over
  };
};

export const fakeKube = (over: Partial<KubeAccess> = {}): KubeAccess => ({
  clusterId: 'k1',
  name: 'prod-cluster',
  environment: 'staging',
  readOnly: false,
  namespaces: vi.fn(async () => ['prod']),
  list: vi.fn(async () => listing()),
  get: vi.fn(async (args: { kind: string; name: string; namespace?: string }) => ({
    ref: {
      group: 'apps',
      version: 'v1',
      resource: 'deployments',
      kind: 'Deployment',
      namespace: args.namespace ?? 'prod',
      name: args.name
    },
    format: 'yaml' as const,
    text: 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: api\n',
    truncated: false,
    masked: 0
  })),
  describe: vi.fn(async (args: { kind: string; name: string; namespace?: string }) => ({
    object: {
      ref: {
        group: '',
        version: 'v1',
        resource: 'pods',
        kind: 'Pod',
        namespace: args.namespace ?? 'prod',
        name: args.name
      },
      format: 'yaml' as const,
      text: 'kind: Pod\nmetadata:\n  name: api-2\n',
      truncated: false,
      masked: 0
    },
    events: listing({
      resource: { group: '', version: 'v1', resource: 'events', kind: 'Event', namespaced: true },
      columns: ['Reason', 'Object', 'Message'],
      items: [
        {
          name: 'e1',
          namespace: 'prod',
          cells: ['BackOff', 'pod/api-2', 'Back-off restarting failed container']
        }
      ]
    })
  })),
  events: vi.fn(async () => listing()),
  logs: vi.fn(async (args: { namespace: string; pod: string }) => ({
    namespace: args.namespace,
    pod: args.pod,
    container: 'api',
    text: 'starting\nlistening on 8080\n',
    lines: 2,
    truncated: false,
    endedBy: 'completed' as const
  })),
  metrics: vi.fn(async () => ({
    kind: 'pods' as const,
    available: true,
    rows: [{ namespace: 'prod', name: 'api-1', cpuMilli: 120, memoryBytes: 300 * 1024 * 1024 }],
    total: 1,
    truncated: false
  })),
  rbacCan: vi.fn(async () => ({ allowed: true })),
  helmReleases: vi.fn(async () => ({ releases: [], truncated: false })),
  objectRef: vi.fn(async (args: { kind: string; name: string; namespace?: string }) => ({
    group: 'apps',
    version: 'v1',
    resource: 'deployments',
    kind: 'Deployment',
    namespace: args.namespace ?? 'prod',
    name: args.name
  })),
  describeWrite: vi.fn((action: KubeWriteAction, opts?: { dryRun?: boolean }) =>
    describeOf(action, opts?.dryRun ? { dryRun: true } : {})
  ),
  write: vi.fn(
    async (action: KubeWriteAction, opts?: { dryRun?: boolean }): Promise<KubeWriteOutcome> => {
      const description = describeOf(action, opts?.dryRun ? { dryRun: true } : {});
      return { summary: `${action.type} done`, dryRun: description.dryRun, description };
    }
  ),
  exec: vi.fn(async (args: { namespace: string; pod: string }) => ({
    namespace: args.namespace,
    pod: args.pod,
    container: 'api',
    command: ['ls', '/'],
    stdout: 'bin\netc\n',
    stderr: '',
    exitCode: 0,
    endedBy: 'completed' as const,
    timedOut: false,
    truncated: { stdout: false, stderr: false }
  })),
  kubectl: vi.fn(async (args: string[]) => ({
    args,
    output: 'deployment "api" successfully rolled out\n',
    exitCode: 0,
    endedBy: 'completed' as const,
    timedOut: false,
    truncated: false
  })),
  close: vi.fn(),
  ...over
});

/** The broker world with a full fake cluster access (the harness's own default stands in for any cluster). */
export function kubeWorld(options: Parameters<typeof remoteWorld>[0] & { kube?: KubeAccess } = {}) {
  const kube = options.kube ?? fakeKube();
  return { ...remoteWorld({ ...options, kube }), kube };
}
