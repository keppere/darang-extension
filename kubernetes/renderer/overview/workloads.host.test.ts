import { describe, expect, it } from 'vitest';
import { overviewFor } from './index';
import { WORKLOAD_OVERVIEWS } from './workloads';
import type { KubeObject } from '../columns/types';
import type { OverviewContext } from './types';
import { valueAtPath } from './editHelpers';

const ctx: OverviewContext = { now: new Date('2026-10-31T12:00:00Z').getTime(), zone: 'UTC' };

describe('WORKLOAD_OVERVIEWS registration', () => {
  it('registers all 7 workload kinds in overviewFor', () => {
    expect(overviewFor('', 'Pod')).toBeDefined();
    expect(overviewFor('apps', 'Deployment')).toBeDefined();
    expect(overviewFor('apps', 'StatefulSet')).toBeDefined();
    expect(overviewFor('apps', 'DaemonSet')).toBeDefined();
    expect(overviewFor('apps', 'ReplicaSet')).toBeDefined();
    expect(overviewFor('batch', 'Job')).toBeDefined();
    expect(overviewFor('batch', 'CronJob')).toBeDefined();
  });
});

describe('Pod overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === '' && o.kind === 'Pod')!;

  it('summarizes a full pod with properties, tolerations, node selector, affinity, volumes, image pull secrets, and container cards', () => {
    const pod: KubeObject = {
      metadata: {
        name: 'web-pod',
        namespace: 'prod',
        creationTimestamp: '2026-10-31T10:00:00Z',
        ownerReferences: [
          {
            apiVersion: 'apps/v1',
            kind: 'ReplicaSet',
            name: 'web-deploy-12345'
          }
        ]
      },
      spec: {
        nodeName: 'node-1',
        serviceAccountName: 'web-sa',
        priorityClassName: 'high-priority',
        runtimeClassName: 'gvisor',
        restartPolicy: 'Always',
        dnsPolicy: 'ClusterFirst',
        nodeSelector: {
          'topology.kubernetes.io/zone': 'us-east-1a'
        },
        affinity: {
          nodeAffinity: {
            requiredDuringSchedulingIgnoredDuringExecution: {}
          }
        },
        tolerations: [
          {
            key: 'node.kubernetes.io/not-ready',
            operator: 'Exists',
            effect: 'NoExecute',
            tolerationSeconds: 300
          }
        ],
        volumes: [
          {
            name: 'config-vol',
            configMap: { name: 'app-config' }
          },
          {
            name: 'data-vol',
            persistentVolumeClaim: { claimName: 'app-data' }
          }
        ],
        imagePullSecrets: [{ name: 'reg-secret' }],
        initContainers: [
          {
            name: 'init-db',
            image: 'busybox:latest',
            command: ['sh', '-c', 'echo init']
          }
        ],
        containers: [
          {
            name: 'nginx',
            image: 'nginx:1.25',
            imagePullPolicy: 'IfNotPresent',
            ports: [{ name: 'http', containerPort: 80, protocol: 'TCP', hostPort: 8080 }],
            env: [
              { name: 'ENV_MODE', value: 'production' },
              {
                name: 'API_SECRET',
                valueFrom: { secretKeyRef: { name: 'api-sec', key: 'token' } }
              }
            ],
            resources: {
              requests: { cpu: '100m', memory: '128Mi' },
              limits: { cpu: '500m', memory: '512Mi' }
            },
            livenessProbe: {
              httpGet: { path: '/healthz', port: 80 }
            },
            volumeMounts: [
              { name: 'config-vol', mountPath: '/etc/nginx', readOnly: true },
              { name: 'data-vol', mountPath: '/data', subPath: 'html' }
            ],
            securityContext: {
              runAsNonRoot: true
            }
          }
        ]
      },
      status: {
        phase: 'Running',
        podIP: '10.244.0.15',
        podIPs: [{ ip: '10.244.0.15' }, { ip: 'fd00::15' }],
        hostIP: '192.168.1.10',
        qosClass: 'Guaranteed',
        initContainerStatuses: [
          {
            name: 'init-db',
            ready: true,
            restartCount: 0,
            state: { terminated: { exitCode: 0, reason: 'Completed' } }
          }
        ],
        containerStatuses: [
          {
            name: 'nginx',
            ready: true,
            restartCount: 1,
            started: true,
            state: { running: { startedAt: '2026-10-31T10:05:00Z' } }
          }
        ]
      }
    };

    const sections = spec.summarize(pod, ctx);

    // Section 0: Properties block (no title)
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows.map(r => r.label)).toEqual([
      'Created',
      'Name',
      'Namespace',
      'Controlled By',
      'Status',
      'Node',
      'Pod IP',
      'Pod IPs',
      'Host IP',
      'Service Account',
      'QoS Class',
      'Priority Class',
      'Runtime Class',
      'Restart Policy',
      'DNS Policy',
      'Active Deadline Seconds'
    ]);

    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));
    expect(rowsByLabel.get('Status')?.value).toBe('Running');
    expect(rowsByLabel.get('Status')?.tone).toBe('ok');
    expect(rowsByLabel.get('Namespace')?.link).toEqual({ kind: 'Namespace', name: 'prod' });
    expect(rowsByLabel.get('Controlled By')?.link).toEqual({
      kind: 'ReplicaSet',
      name: 'web-deploy-12345',
      namespace: 'prod'
    });
    expect(rowsByLabel.get('Node')?.link).toEqual({ kind: 'Node', name: 'node-1' });
    expect(rowsByLabel.get('Pod IP')?.value).toBe('10.244.0.15');
    expect(rowsByLabel.get('Pod IPs')?.value).toBe('10.244.0.15, fd00::15');
    expect(rowsByLabel.get('Host IP')?.value).toBe('192.168.1.10');
    expect(rowsByLabel.get('Service Account')?.link).toEqual({
      kind: 'ServiceAccount',
      name: 'web-sa',
      namespace: 'prod'
    });
    expect(rowsByLabel.get('Priority Class')?.link).toEqual({
      kind: 'PriorityClass',
      name: 'high-priority'
    });
    expect(rowsByLabel.get('Runtime Class')?.link).toEqual({
      kind: 'RuntimeClass',
      name: 'gvisor'
    });
    expect(rowsByLabel.get('Restart Policy')?.value).toBe('Always');
    expect(rowsByLabel.get('DNS Policy')?.value).toBe('ClusterFirst');
    expect(rowsByLabel.get('Active Deadline Seconds')?.value).toBe('—');
    expect(rowsByLabel.get('Active Deadline Seconds')?.edit).toEqual({
      path: ['spec', 'activeDeadlineSeconds'],
      control: { type: 'int', min: 1 },
      clearable: true,
      unset: true
    });

    // Section 1: Containers Summary Table
    expect(sections[1].title).toBe('Containers');
    expect(sections[1].table).toEqual({
      headers: ['Name', 'Image', 'State', 'Ready', 'Restarts', 'Age'],
      kinds: ['text', 'text', 'status', 'text', 'number', 'age'],
      lines: [['nginx', 'nginx:1.25', 'Running', 'True', '1', '2026-10-31T10:05:00Z']]
    });

    // Section 2: Tolerations
    expect(sections[2].title).toBe('Tolerations');
    expect(sections[2].table).toEqual({
      headers: ['Key', 'Operator', 'Value', 'Effect', 'Seconds'],
      kinds: ['text', 'text', 'text', 'text', 'number'],
      lines: [['node.kubernetes.io/not-ready', 'Exists', '—', 'NoExecute', '300']],
      edit: {
        path: ['spec', 'tolerations'],
        columns: [
          { field: ['key'], control: { type: 'string' } },
          { field: ['operator'], control: { type: 'enum', options: ['Equal', 'Exists'] } },
          { field: ['value'], control: { type: 'string' } },
          {
            field: ['effect'],
            control: {
              type: 'enum',
              options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
            }
          },
          { field: ['tolerationSeconds'], control: { type: 'int', min: 0 } }
        ],
        addable: true,
        removable: false,
        newItem: { operator: 'Exists' }
      }
    });

    // Section 3: Node Selector (read-only on existing Pod: no mapEdit)
    expect(sections[3].title).toBe('Node Selector');
    expect(sections[3].mapEdit).toBeUndefined();
    expect(sections[3].rows).toEqual([
      { label: 'topology.kubernetes.io/zone', value: 'us-east-1a', mono: true }
    ]);

    // Section 4: Affinity
    expect(sections[4].title).toBe('Affinity');
    expect(sections[4].rows).toEqual([{ label: 'Node Affinity', value: 'Required terms' }]);

    // Section 5: Volumes (with links to ConfigMap and PVC)
    expect(sections[5].title).toBe('Volumes');
    expect(sections[5].table?.headers).toEqual(['Name', 'Type', 'Source']);
    expect(sections[5].table?.kinds).toEqual(['text', 'text', 'link']);
    expect(sections[5].table?.lines).toEqual([
      ['config-vol', 'ConfigMap', 'app-config'],
      ['data-vol', 'PersistentVolumeClaim', 'app-data']
    ]);
    expect(sections[5].table?.links).toEqual([
      [undefined, undefined, { kind: 'ConfigMap', name: 'app-config', namespace: 'prod' }],
      [undefined, undefined, { kind: 'PersistentVolumeClaim', name: 'app-data', namespace: 'prod' }]
    ]);

    // Section 6: Image Pull Secrets
    expect(sections[6].title).toBe('Image Pull Secrets');
    expect(sections[6].rows).toEqual([
      {
        label: 'Secret',
        value: 'reg-secret',
        mono: true,
        link: { kind: 'Secret', name: 'reg-secret', namespace: 'prod' }
      }
    ]);

    // Section 7+: Init container card
    const initCard = sections.filter(s => s.group === 'Init container init-db');
    expect(initCard.length).toBeGreaterThan(0);
    const initProps = initCard[0].rows;
    expect(initProps.find(r => r.label === 'Image')?.value).toBe('busybox:latest');
    expect(initProps.find(r => r.label === 'State')?.value).toBe(
      'Terminated (exit code 0, Completed)'
    );

    // Container card: Container nginx
    const nginxCard = sections.filter(s => s.group === 'Container nginx');
    const nginxTitles = nginxCard.map(s => s.title);
    expect(nginxTitles).toContain('Ports');
    expect(nginxTitles).toContain('Environment');
    expect(nginxTitles).toContain('Resources');
    expect(nginxTitles).toContain('Probes');
    expect(nginxTitles).toContain('Volume Mounts');
    expect(nginxTitles).toContain('Security Context');

    const mountsSection = nginxCard.find(s => s.title === 'Volume Mounts')!;
    expect(mountsSection.table?.kinds).toEqual(['link', 'text', 'text', 'text']);
    expect(mountsSection.table?.lines).toEqual([
      ['config-vol', '/etc/nginx', '—', 'true'],
      ['data-vol', '/data', 'html', 'false']
    ]);
    expect(mountsSection.table?.links).toEqual([
      [
        { kind: 'ConfigMap', name: 'app-config', namespace: 'prod' },
        undefined,
        undefined,
        undefined
      ],
      [
        { kind: 'PersistentVolumeClaim', name: 'app-data', namespace: 'prod' },
        undefined,
        undefined,
        undefined
      ]
    ]);

    const envSection = nginxCard.find(s => s.title === 'Environment')!;
    expect(envSection.table?.lines).toEqual([
      ['ENV_MODE', 'production', 'Value'],
      ['API_SECRET', '—', 'Secret api-sec/token']
    ]);
    expect(envSection.table?.links).toEqual([
      [undefined, undefined, undefined],
      [undefined, undefined, { kind: 'Secret', name: 'api-sec', namespace: 'prod' }]
    ]);
  });

  it('sets error tone on Pod status when CrashLoopBackOff occurs', () => {
    const pod: KubeObject = {
      metadata: { name: 'failing-pod', namespace: 'default' },
      status: {
        phase: 'Running',
        containerStatuses: [
          { name: 'app', ready: false, state: { waiting: { reason: 'CrashLoopBackOff' } } }
        ]
      }
    };
    const sections = spec.summarize(pod, ctx);
    const statusRow = sections[0].rows.find(r => r.label === 'Status');
    expect(statusRow?.value).toBe('CrashLoopBackOff');
    expect(statusRow?.tone).toBe('error');
  });

  it('handles minimal/empty pod without throwing', () => {
    const empty: KubeObject = {};
    const sections = spec.summarize(empty, ctx);
    expect(sections).toHaveLength(2);
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows.map(r => r.label)).toEqual([
      'Created',
      'Name',
      'Namespace',
      'Status',
      'Pod IPs',
      'QoS Class'
    ]);
    expect(sections[1].title).toBe('Tolerations');
    expect(sections[1].table?.lines).toEqual([]);
    expect(sections[1].table?.edit?.addable).toBe(true);
  });
});

describe('Deployment overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'Deployment')!;

  it('summarizes a deployment with full properties, strategy, replicas breakdown, and template container cards', () => {
    const deploy: KubeObject = {
      metadata: {
        name: 'web-deploy',
        namespace: 'prod',
        creationTimestamp: '2026-10-31T08:00:00Z'
      },
      spec: {
        replicas: 3,
        strategy: {
          type: 'RollingUpdate',
          rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' }
        },
        selector: { matchLabels: { app: 'web', env: 'prod' } },
        minReadySeconds: 10,
        revisionHistoryLimit: 5,
        progressDeadlineSeconds: 300,
        paused: false,
        template: {
          spec: {
            volumes: [{ name: 'cfg-vol', configMap: { name: 'web-config' } }],
            containers: [
              {
                name: 'web',
                image: 'nginx:alpine',
                ports: [{ containerPort: 80, protocol: 'TCP' }],
                volumeMounts: [{ name: 'cfg-vol', mountPath: '/etc/nginx' }]
              }
            ]
          }
        }
      },
      status: {
        replicas: 3,
        readyReplicas: 3,
        updatedReplicas: 3,
        availableReplicas: 3,
        unavailableReplicas: 0
      }
    };

    const sections = spec.summarize(deploy, ctx);

    // Section 0: Properties
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      {
        label: 'Created',
        value: '2026-10-31 08:00:00',
        title: '2026-10-31T08:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Name', value: 'web-deploy' },
      { label: 'Namespace', value: 'prod', link: { kind: 'Namespace', name: 'prod' } },
      {
        label: 'Replicas',
        value: '3 / 3 ready (3 updated, 3 available)',
        tone: 'ok',
        edit: { path: ['spec', 'replicas'], control: { type: 'int', min: 0 } }
      },
      {
        label: 'Strategy',
        value: 'RollingUpdate',
        edit: {
          path: ['spec', 'strategy', 'type'],
          control: { type: 'enum', options: ['RollingUpdate', 'Recreate'] }
        }
      },
      {
        label: 'Max Surge',
        value: '25%',
        edit: {
          path: ['spec', 'strategy', 'rollingUpdate', 'maxSurge'],
          control: { type: 'intOrPercent' },
          clearable: true
        }
      },
      {
        label: 'Max Unavailable',
        value: '25%',
        edit: {
          path: ['spec', 'strategy', 'rollingUpdate', 'maxUnavailable'],
          control: { type: 'intOrPercent' },
          clearable: true
        }
      },
      {
        label: 'Selector',
        value: 'app=web, env=prod',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: 'A selector cannot be changed after creation'
        }
      },
      {
        label: 'Min Ready Seconds',
        value: '10s',
        edit: {
          path: ['spec', 'minReadySeconds'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Revision History Limit',
        value: '5',
        edit: {
          path: ['spec', 'revisionHistoryLimit'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Progress Deadline',
        value: '300s',
        edit: {
          path: ['spec', 'progressDeadlineSeconds'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Paused',
        value: 'false',
        tone: undefined,
        edit: { path: ['spec', 'paused'], control: { type: 'bool' }, clearable: true }
      }
    ]);

    // Section 1: Template Containers Summary Table
    expect(sections[1].title).toBe('Containers');
    expect(sections[1].table).toEqual({
      headers: ['Name', 'Image', 'Ports'],
      kinds: ['text', 'text', 'text'],
      lines: [['web', 'nginx:alpine', '80/TCP']]
    });

    // Section 2: Pod Template
    expect(sections[2].title).toBe('Pod Template');
    expect(sections[2].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);
    expect(sections[2].rows.map(r => r.edit?.unset)).toEqual([true, true, true]);

    // Section 3: Node Selector (mapEdit even when empty)
    expect(sections[3].title).toBe('Node Selector');
    expect(sections[3].rows).toEqual([]);
    expect(sections[3].mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });

    // Container card: Container web
    const webCard = sections.filter(s => s.group === 'Container web');
    expect(webCard.length).toBeGreaterThan(0);
    const mounts = webCard.find(s => s.title === 'Volume Mounts');
    expect(mounts?.table?.links).toEqual([
      [
        { kind: 'ConfigMap', name: 'web-config', namespace: 'prod' },
        undefined,
        undefined,
        undefined
      ]
    ]);
  });

  it('sets warn tone when replicas are not fully ready', () => {
    const deploy: KubeObject = {
      metadata: { name: 'web-deploy' },
      spec: { replicas: 3 },
      status: { readyReplicas: 1, updatedReplicas: 3, availableReplicas: 1, unavailableReplicas: 2 }
    };
    const sections = spec.summarize(deploy, ctx);
    const replicasRow = sections[0].rows.find(r => r.label === 'Replicas');
    expect(replicasRow?.tone).toBe('warn');
    expect(replicasRow?.value).toBe('1 / 3 ready (3 updated, 1 available, 2 unavailable)');
  });

  it('handles empty deployment', () => {
    const empty: KubeObject = {};
    const sections = spec.summarize(empty, ctx);
    expect(sections).toHaveLength(1);
    expect(sections[0].rows).toEqual([
      { label: 'Created', value: '' },
      { label: 'Name', value: '' },
      { label: 'Namespace', value: '' },
      {
        label: 'Replicas',
        value: '0 / 0 ready (0 updated, 0 available)',
        tone: 'warn',
        edit: { path: ['spec', 'replicas'], control: { type: 'int', min: 0 } }
      },
      {
        label: 'Strategy',
        value: 'RollingUpdate',
        edit: {
          path: ['spec', 'strategy', 'type'],
          control: { type: 'enum', options: ['RollingUpdate', 'Recreate'] }
        }
      },
      {
        label: 'Selector',
        value: '—',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: 'A selector cannot be changed after creation'
        }
      }
    ]);
  });

  it('a Deployment without tolerations, editable emits an empty addable Tolerations section', () => {
    const deploy: KubeObject = {
      metadata: { name: 'web-deploy', namespace: 'default' },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'web', image: 'nginx:alpine' }]
          }
        }
      }
    };
    const sections = spec.summarize(deploy, ctx);
    const tolerationsSec = sections.find(s => s.title === 'Tolerations');
    expect(tolerationsSec).toBeDefined();
    expect(tolerationsSec?.table?.lines).toEqual([]);
    expect(tolerationsSec?.table?.edit).toEqual({
      path: ['spec', 'template', 'spec', 'tolerations'],
      columns: [
        { field: ['key'], control: { type: 'string' } },
        { field: ['operator'], control: { type: 'enum', options: ['Equal', 'Exists'] } },
        { field: ['value'], control: { type: 'string' } },
        {
          field: ['effect'],
          control: {
            type: 'enum',
            options: ['NoSchedule', 'PreferNoSchedule', 'NoExecute']
          }
        },
        { field: ['tolerationSeconds'], control: { type: 'int', min: 0 } }
      ],
      addable: true,
      removable: true,
      newItem: { operator: 'Exists' }
    });
  });
});

describe('StatefulSet overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'StatefulSet')!;

  it('summarizes a statefulset with properties, volume claim templates, and containers', () => {
    const sts: KubeObject = {
      metadata: {
        name: 'cassandra',
        namespace: 'database',
        creationTimestamp: '2026-10-30T12:00:00Z'
      },
      spec: {
        serviceName: 'cassandra-svc',
        podManagementPolicy: 'Parallel',
        updateStrategy: {
          type: 'RollingUpdate',
          rollingUpdate: { partition: 1 }
        },
        replicas: 3,
        selector: { matchLabels: { app: 'cassandra' } },
        volumeClaimTemplates: [
          {
            metadata: { name: 'data' },
            spec: {
              storageClassName: 'fast-ssd',
              resources: { requests: { storage: '100Gi' } }
            }
          }
        ],
        template: {
          spec: {
            containers: [
              { name: 'cassandra', image: 'cassandra:4.0', ports: [{ containerPort: 9042 }] }
            ]
          }
        }
      },
      status: {
        replicas: 3,
        readyReplicas: 3,
        currentReplicas: 3,
        updatedReplicas: 3
      }
    };

    const sections = spec.summarize(sts, ctx);

    // Section 0: Properties
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      {
        label: 'Created',
        value: '2026-10-30 12:00:00',
        title: '2026-10-30T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Name', value: 'cassandra' },
      { label: 'Namespace', value: 'database', link: { kind: 'Namespace', name: 'database' } },
      {
        label: 'Service Name',
        value: 'cassandra-svc',
        mono: true,
        link: { kind: 'Service', name: 'cassandra-svc', namespace: 'database' },
        edit: {
          path: ['spec', 'serviceName'],
          control: { type: 'string' },
          lockedReason: 'A StatefulSet serviceName cannot be changed after creation'
        }
      },
      {
        label: 'Pod Management Policy',
        value: 'Parallel',
        edit: {
          path: ['spec', 'podManagementPolicy'],
          control: { type: 'string' },
          lockedReason: 'Pod management policy cannot be changed after creation'
        }
      },
      {
        label: 'Update Strategy',
        value: 'RollingUpdate',
        edit: {
          path: ['spec', 'updateStrategy', 'type'],
          control: { type: 'enum', options: ['RollingUpdate', 'OnDelete'] }
        }
      },
      {
        label: 'Partition',
        value: '1',
        edit: {
          path: ['spec', 'updateStrategy', 'rollingUpdate', 'partition'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Pods / Replicas',
        value: 'Ready: 3/3 (Desired Replicas: 3, Current: 3, Updated: 3)',
        edit: { path: ['spec', 'replicas'], control: { type: 'int', min: 0 } }
      },
      {
        label: 'Selector',
        value: 'app=cassandra',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: 'A selector cannot be changed after creation'
        }
      },
      {
        label: 'Min Ready Seconds',
        value: '—',
        edit: {
          path: ['spec', 'minReadySeconds'],
          control: { type: 'int', min: 0 },
          clearable: true,
          unset: true
        }
      },
      {
        label: 'Revision History Limit',
        value: '—',
        edit: {
          path: ['spec', 'revisionHistoryLimit'],
          control: { type: 'int', min: 0 },
          clearable: true,
          unset: true
        }
      },
      { label: 'Status', value: 'Running', tone: 'ok' }
    ]);

    // Section 1: Volume Claim Templates with StorageClass link
    expect(sections[1].title).toBe('Volume Claim Templates');
    expect(sections[1].table).toEqual({
      headers: ['Name', 'Storage', 'Storage Class'],
      kinds: ['text', 'text', 'link'],
      lines: [['data', '100Gi', 'fast-ssd']],
      links: [[undefined, undefined, { kind: 'StorageClass', name: 'fast-ssd' }]]
    });

    // Section 2: Containers summary
    expect(sections[2].title).toBe('Containers');
    expect(sections[2].table).toEqual({
      headers: ['Name', 'Image', 'Ports'],
      kinds: ['text', 'text', 'text'],
      lines: [['cassandra', 'cassandra:4.0', '9042/TCP']]
    });

    // Section 3: Pod Template
    expect(sections[3].title).toBe('Pod Template');
    expect(sections[3].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);

    // Section 4: Node Selector
    expect(sections[4].title).toBe('Node Selector');
    expect(sections[4].mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });

    // Container card: Container cassandra
    const cassandraCard = sections.filter(s => s.group === 'Container cassandra');
    expect(cassandraCard.length).toBeGreaterThan(0);
  });

  it('shows Degraded status when readyReplicas < replicas', () => {
    const sts: KubeObject = {
      spec: { replicas: 3 },
      status: { readyReplicas: 2 }
    };
    const sections = spec.summarize(sts, ctx);
    const statusRow = sections[0].rows.find(r => r.label === 'Status');
    expect(statusRow?.value).toBe('Degraded');
    expect(statusRow?.tone).toBe('warn');
  });
});

describe('DaemonSet overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'DaemonSet')!;

  it('summarizes a daemonset with properties, update strategy, scheduling, and container cards', () => {
    const ds: KubeObject = {
      metadata: {
        name: 'node-exporter',
        namespace: 'monitoring',
        creationTimestamp: '2026-10-29T12:00:00Z'
      },
      spec: {
        updateStrategy: { type: 'RollingUpdate' },
        selector: { matchLabels: { app: 'node-exporter' } },
        template: {
          spec: {
            nodeSelector: { role: 'monitoring' },
            containers: [{ name: 'exporter', image: 'prom/node-exporter:v1.5' }]
          }
        }
      },
      status: {
        desiredNumberScheduled: 4,
        currentNumberScheduled: 4,
        numberReady: 4,
        updatedNumberScheduled: 4,
        numberAvailable: 4,
        numberMisscheduled: 0
      }
    };

    const sections = spec.summarize(ds, ctx);
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      {
        label: 'Created',
        value: '2026-10-29 12:00:00',
        title: '2026-10-29T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Name', value: 'node-exporter' },
      { label: 'Namespace', value: 'monitoring', link: { kind: 'Namespace', name: 'monitoring' } },
      {
        label: 'Update Strategy',
        value: 'RollingUpdate',
        edit: {
          path: ['spec', 'updateStrategy', 'type'],
          control: { type: 'enum', options: ['RollingUpdate', 'OnDelete'] }
        }
      },
      {
        label: 'Max Unavailable',
        value: '—',
        edit: {
          path: ['spec', 'updateStrategy', 'rollingUpdate', 'maxUnavailable'],
          control: { type: 'intOrPercent' },
          clearable: true,
          unset: true
        }
      },
      {
        label: 'Max Surge',
        value: '—',
        edit: {
          path: ['spec', 'updateStrategy', 'rollingUpdate', 'maxSurge'],
          control: { type: 'intOrPercent' },
          clearable: true,
          unset: true
        }
      },
      {
        label: 'Pods / Scheduling',
        value: '4 desired, 4 current, 4 ready, 4 up-to-date, 4 available'
      },
      { label: 'Node Selector', value: 'role=monitoring', mono: true },
      {
        label: 'Selector',
        value: 'app=node-exporter',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: 'A selector cannot be changed after creation'
        }
      },
      {
        label: 'Min Ready Seconds',
        value: '—',
        edit: {
          path: ['spec', 'minReadySeconds'],
          control: { type: 'int', min: 0 },
          clearable: true,
          unset: true
        }
      },
      {
        label: 'Revision History Limit',
        value: '—',
        edit: {
          path: ['spec', 'revisionHistoryLimit'],
          control: { type: 'int', min: 0 },
          clearable: true,
          unset: true
        }
      },
      { label: 'Status', value: 'Running', tone: 'ok' }
    ]);

    expect(sections[1].title).toBe('Containers');
    expect(sections[1].table?.lines).toEqual([['exporter', 'prom/node-exporter:v1.5', '—']]);

    expect(sections[2].title).toBe('Pod Template');
    expect(sections[2].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);

    expect(sections[3].title).toBe('Node Selector');
    expect(sections[3].rows).toEqual([{ label: 'role', value: 'monitoring', mono: true }]);
    expect(sections[3].mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });

    const exporterCard = sections.filter(s => s.group === 'Container exporter');
    expect(exporterCard.length).toBeGreaterThan(0);
  });
});

describe('ReplicaSet overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'ReplicaSet')!;

  it('summarizes a replicaset with properties, owner link, and containers', () => {
    const rs: KubeObject = {
      metadata: {
        name: 'worker-rs',
        namespace: 'default',
        creationTimestamp: '2026-10-28T12:00:00Z',
        ownerReferences: [
          {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name: 'worker-deploy'
          }
        ]
      },
      spec: {
        replicas: 2,
        selector: { matchLabels: { app: 'worker' } },
        template: {
          spec: {
            containers: [{ name: 'worker', image: 'worker:latest' }]
          }
        }
      },
      status: {
        replicas: 2,
        readyReplicas: 2
      }
    };

    const sections = spec.summarize(rs, ctx);
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      {
        label: 'Created',
        value: '2026-10-28 12:00:00',
        title: '2026-10-28T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Name', value: 'worker-rs' },
      { label: 'Namespace', value: 'default', link: { kind: 'Namespace', name: 'default' } },
      {
        label: 'Controlled By',
        value: 'Deployment worker-deploy',
        mono: true,
        link: { kind: 'Deployment', name: 'worker-deploy', namespace: 'default' }
      },
      {
        label: 'Replicas',
        value: 'Desired: 2 | Current: 2 | Ready: 2',
        tone: 'ok',
        edit: { path: ['spec', 'replicas'], control: { type: 'int', min: 0 } }
      },
      {
        label: 'Selector',
        value: 'app=worker',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: 'A selector cannot be changed after creation'
        }
      },
      {
        label: 'Min Ready Seconds',
        value: '—',
        edit: {
          path: ['spec', 'minReadySeconds'],
          control: { type: 'int', min: 0 },
          clearable: true,
          unset: true
        }
      },
      { label: 'Status', value: 'Running', tone: 'ok' }
    ]);

    expect(sections[1].title).toBe('Containers');
    expect(sections[2].title).toBe('Pod Template');
    expect(sections[2].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);
    expect(sections[3].title).toBe('Node Selector');
    expect(sections[3].mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });

    const workerCard = sections.filter(s => s.group === 'Container worker');
    expect(workerCard.length).toBeGreaterThan(0);
  });
});

describe('Job overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'batch' && o.kind === 'Job')!;

  it('summarizes a completed job with properties, duration, pod status, and container cards', () => {
    const job: KubeObject = {
      metadata: {
        name: 'db-migration',
        namespace: 'default',
        creationTimestamp: '2026-10-27T12:00:00Z',
        ownerReferences: [
          {
            apiVersion: 'batch/v1',
            kind: 'CronJob',
            name: 'db-cron'
          }
        ]
      },
      spec: {
        completions: 1,
        parallelism: 1,
        backoffLimit: 3,
        activeDeadlineSeconds: 600,
        ttlSecondsAfterFinished: 3600,
        completionMode: 'NonIndexed',
        selector: { matchLabels: { 'controller-uid': 'uuid-123' } },
        template: {
          spec: {
            containers: [{ name: 'migrator', image: 'migrate:v1' }]
          }
        }
      },
      status: {
        succeeded: 1,
        failed: 0,
        active: 0,
        startTime: '2026-10-27T12:00:00Z',
        completionTime: '2026-10-27T12:02:15Z'
      }
    };

    const sections = spec.summarize(job, ctx);
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows).toEqual([
      {
        label: 'Created',
        value: '2026-10-27 12:00:00',
        title: '2026-10-27T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Name', value: 'db-migration' },
      { label: 'Namespace', value: 'default', link: { kind: 'Namespace', name: 'default' } },
      {
        label: 'Controlled By',
        value: 'CronJob db-cron',
        mono: true,
        link: { kind: 'CronJob', name: 'db-cron', namespace: 'default' }
      },
      {
        label: 'Completions',
        value: '1/1 (Failed: 0)',
        edit: {
          path: ['spec', 'completions'],
          control: { type: 'int', min: 1 },
          lockedReason: "A job's pod template cannot be changed after creation"
        }
      },
      {
        label: 'Parallelism',
        value: '1',
        edit: { path: ['spec', 'parallelism'], control: { type: 'int', min: 0 }, clearable: true }
      },
      {
        label: 'Backoff Limit',
        value: '3',
        edit: {
          path: ['spec', 'backoffLimit'],
          control: { type: 'int', min: 0 },
          lockedReason: "A job's pod template cannot be changed after creation"
        }
      },
      {
        label: 'Active Deadline Seconds',
        value: '600s',
        edit: {
          path: ['spec', 'activeDeadlineSeconds'],
          control: { type: 'int', min: 1 },
          clearable: true
        }
      },
      {
        label: 'TTL Seconds After Finished',
        value: '3600s',
        edit: {
          path: ['spec', 'ttlSecondsAfterFinished'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Suspend',
        value: '—',
        edit: {
          path: ['spec', 'suspend'],
          control: { type: 'bool' },
          clearable: true,
          unset: true
        }
      },
      {
        label: 'Completion Mode',
        value: 'NonIndexed',
        edit: {
          path: ['spec', 'completionMode'],
          control: { type: 'string' },
          lockedReason: "A job's pod template cannot be changed after creation"
        }
      },
      {
        label: 'Start Time',
        value: '2026-10-27 12:00:00',
        title: '2026-10-27T12:00:00Z · shown in UTC (UTC+00:00)'
      },
      {
        label: 'Completion Time',
        value: '2026-10-27 12:02:15',
        title: '2026-10-27T12:02:15Z · shown in UTC (UTC+00:00)'
      },
      { label: 'Duration', value: '2m 15s' },
      { label: 'Pods Status', value: 'Succeeded: 1, Failed: 0, Active: 0', tone: 'ok' },
      {
        label: 'Selector',
        value: 'controller-uid=uuid-123',
        mono: true,
        edit: {
          path: ['spec', 'selector'],
          control: { type: 'string' },
          lockedReason: "A job's pod template cannot be changed after creation"
        }
      },
      { label: 'Status', value: 'Complete', tone: 'ok' }
    ]);

    expect(sections[1].title).toBe('Containers');
    expect(sections[1].table?.lines).toEqual([['migrator', 'migrate:v1']]);

    expect(sections[2].title).toBe('Pod Template');
    expect(sections[2].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);
    expect(
      sections[2].rows.every(
        r => r.edit?.lockedReason === "A job's pod template cannot be changed after creation"
      )
    ).toBe(true);
    expect(sections.find(s => s.title === 'Node Selector')).toBeUndefined();

    const migratorCard = sections.filter(s => s.group === 'Container migrator');
    expect(migratorCard.length).toBeGreaterThan(0);
  });

  it('sets error tone when job has failed pods', () => {
    const job: KubeObject = {
      spec: { completions: 1 },
      status: { succeeded: 0, failed: 3 }
    };
    const sections = spec.summarize(job, ctx);
    const statusRow = sections[0].rows.find(r => r.label === 'Status');
    expect(statusRow?.value).toBe('Failed');
    expect(statusRow?.tone).toBe('error');
  });

  it('a Job without tolerations (locked pod template) does not emit a Tolerations section', () => {
    const job: KubeObject = {
      metadata: { name: 'migration-job', namespace: 'default' },
      spec: {
        template: {
          spec: {
            containers: [{ name: 'migrator', image: 'migrate:v1' }]
          }
        }
      }
    };
    const sections = spec.summarize(job, ctx);
    const tolerationsSec = sections.find(s => s.title === 'Tolerations');
    expect(tolerationsSec).toBeUndefined();
  });
});

describe('CronJob overview', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'batch' && o.kind === 'CronJob')!;

  it('summarizes a cronjob with properties in benPocket order and active jobs table', () => {
    const cronJob: KubeObject = {
      metadata: {
        name: 'weekly-report',
        namespace: 'analytics',
        creationTimestamp: '2026-10-20T12:00:00Z'
      },
      spec: {
        schedule: '0 0 * * 0',
        suspend: false,
        concurrencyPolicy: 'Forbid',
        startingDeadlineSeconds: 120,
        successfulJobsHistoryLimit: 3,
        failedJobsHistoryLimit: 1,
        timeZone: 'America/New_York',
        jobTemplate: {
          spec: {
            template: {
              spec: {
                containers: [{ name: 'reporter', image: 'reporter:v1' }]
              }
            }
          }
        }
      },
      status: {
        active: [{ name: 'report-xyz', namespace: 'analytics' }],
        lastScheduleTime: '2026-10-31T11:00:00Z' // 1 hour ago
      }
    };

    const sections = spec.summarize(cronJob, ctx);
    expect(sections[0].title).toBeUndefined();
    expect(sections[0].rows.map(r => r.label)).toEqual([
      'Name',
      'Namespace',
      'Schedule',
      'Suspend',
      'Concurrency Policy',
      'Starting Deadline Seconds',
      'Successful Jobs History Limit',
      'Failed Jobs History Limit',
      'Active Jobs',
      'Last Schedule',
      'Next Execution',
      'Time Zone',
      'Age'
    ]);

    expect(sections[0].rows).toEqual([
      { label: 'Name', value: 'weekly-report' },
      { label: 'Namespace', value: 'analytics', link: { kind: 'Namespace', name: 'analytics' } },
      {
        label: 'Schedule',
        value: '0 0 * * 0',
        mono: true,
        edit: { path: ['spec', 'schedule'], control: { type: 'string' } }
      },
      {
        label: 'Suspend',
        value: 'false',
        tone: 'ok',
        edit: { path: ['spec', 'suspend'], control: { type: 'bool' } }
      },
      {
        label: 'Concurrency Policy',
        value: 'Forbid',
        edit: {
          path: ['spec', 'concurrencyPolicy'],
          control: { type: 'enum', options: ['Allow', 'Forbid', 'Replace'] },
          clearable: true
        }
      },
      {
        label: 'Starting Deadline Seconds',
        value: '120s',
        edit: {
          path: ['spec', 'startingDeadlineSeconds'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Successful Jobs History Limit',
        value: '3',
        edit: {
          path: ['spec', 'successfulJobsHistoryLimit'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Failed Jobs History Limit',
        value: '1',
        edit: {
          path: ['spec', 'failedJobsHistoryLimit'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      { label: 'Active Jobs', value: '1' },
      { label: 'Last Schedule', value: '1h' },
      { label: 'Next Execution', value: '-' },
      {
        label: 'Time Zone',
        value: 'America/New_York',
        edit: { path: ['spec', 'timeZone'], control: { type: 'string' }, clearable: true }
      },
      {
        label: 'Age',
        value: '2026-10-20 12:00:00',
        title: '2026-10-20T12:00:00Z · shown in UTC (UTC+00:00)'
      }
    ]);

    // Active Jobs table section
    expect(sections[1].title).toBe('Active Jobs');
    expect(sections[1].table).toEqual({
      headers: ['Name', 'Namespace'],
      kinds: ['link', 'link'],
      lines: [['report-xyz', 'analytics']],
      links: [
        [
          { kind: 'Job', name: 'report-xyz', namespace: 'analytics' },
          { kind: 'Namespace', name: 'analytics' }
        ]
      ]
    });

    expect(sections[2].title).toBe('Pod Template');
    expect(sections[2].rows.map(r => r.label)).toEqual([
      'Service Account',
      'Termination Grace Period',
      'Priority Class'
    ]);
    expect(sections[3].title).toBe('Node Selector');
    expect(sections[3].mapEdit).toEqual({
      path: ['spec', 'jobTemplate', 'spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });

    // Container card: Container reporter
    const reporterCard = sections.filter(s => s.group === 'Container reporter');
    expect(reporterCard.length).toBeGreaterThan(0);
  });

  it('sets warn tone on Suspend when true and Next execution N/A', () => {
    const cronJob: KubeObject = {
      spec: { suspend: true }
    };
    const sections = spec.summarize(cronJob, ctx);
    const suspendRow = sections[0].rows.find(r => r.label === 'Suspend');
    expect(suspendRow?.value).toBe('true');
    expect(suspendRow?.tone).toBe('warn');
    const nextRow = sections[0].rows.find(r => r.label === 'Next Execution');
    expect(nextRow?.value).toBe('N/A');
  });
});

// ── Rule 7 tests for all 7 workload kinds ──────────────────────────

describe('Pod Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === '' && o.kind === 'Pod')!;
  const podLockedReason = "A pod's spec cannot be changed after it is created; edit its owner.";

  const samplePod: KubeObject = {
    metadata: {
      name: 'sample-pod',
      namespace: 'default',
      creationTimestamp: '2026-10-31T10:00:00Z'
    },
    spec: {
      nodeName: 'node-1',
      serviceAccountName: 'default-sa',
      priorityClassName: 'high-prio',
      runtimeClassName: 'runc',
      restartPolicy: 'Always',
      dnsPolicy: 'ClusterFirst',
      activeDeadlineSeconds: 120,
      nodeSelector: { disk: 'ssd' },
      tolerations: [{ key: 'app', operator: 'Equal', value: 'blue', effect: 'NoSchedule' }],
      initContainers: [{ name: 'init', image: 'busybox:latest', command: ['echo', 'hi'] }],
      containers: [
        {
          name: 'app',
          image: 'nginx:1.21',
          imagePullPolicy: 'Always',
          resources: {
            requests: { cpu: '100m', memory: '128Mi' },
            limits: { cpu: '200m', memory: '256Mi' }
          },
          livenessProbe: { httpGet: { path: '/health', port: 80 } }
        }
      ]
    },
    status: { phase: 'Running', podIP: '10.0.0.1', qosClass: 'Burstable' }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(samplePod, ctx);
    const topRows = sections[0].rows.filter(r => r.edit);
    const topRowEdits = topRows.map(r => ({ label: r.label, type: r.edit!.control.type }));
    expect(topRowEdits).toEqual([
      { label: 'Node', type: 'string' },
      { label: 'Service Account', type: 'string' },
      { label: 'Priority Class', type: 'string' },
      { label: 'Runtime Class', type: 'string' },
      { label: 'Restart Policy', type: 'enum' },
      { label: 'DNS Policy', type: 'string' },
      { label: 'Active Deadline Seconds', type: 'int' }
    ]);

    const appCard = sections.filter(s => s.group === 'Container app');
    const appRows = appCard.flatMap(s => s.rows).filter(r => r.edit);
    expect(appRows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Image', type: 'string' },
      { label: 'Image Pull Policy', type: 'enum' },
      { label: 'CPU Request', type: 'quantity' },
      { label: 'CPU Limit', type: 'quantity' },
      { label: 'Memory Request', type: 'quantity' },
      { label: 'Memory Limit', type: 'quantity' },
      { label: 'Liveness HTTP Path', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(samplePod, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(samplePod, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason and editable ones do not', () => {
    const sections = spec.summarize(samplePod, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));

    // Immutable pod-level rows
    const immutableLabels = [
      'Node',
      'Service Account',
      'Priority Class',
      'Runtime Class',
      'Restart Policy',
      'DNS Policy'
    ];
    for (const label of immutableLabels) {
      expect(rowsByLabel.get(label)?.edit?.lockedReason).toBe(podLockedReason);
    }

    // Editable pod-level row
    expect(rowsByLabel.get('Active Deadline Seconds')?.edit?.lockedReason).toBeUndefined();

    // Container image is editable on a Pod
    const appCard = sections.filter(s => s.group === 'Container app');
    const imgRow = appCard[0].rows.find(r => r.label === 'Image');
    expect(imgRow?.edit?.lockedReason).toBeUndefined();

    // Container's other properties are locked on Pod
    const pullPolicyRow = appCard[0].rows.find(r => r.label === 'Image Pull Policy');
    expect(pullPolicyRow?.edit?.lockedReason).toBe(podLockedReason);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(samplePod, ctx);
    const statusLabels = [
      'Created',
      'Name',
      'Namespace',
      'Status',
      'Pod IP',
      'Pod IPs',
      'Host IP',
      'QoS Class'
    ];
    for (const label of statusLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      if (row) {
        expect(row.edit, `Row ${label} should not have an edit`).toBeUndefined();
      }
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    // When activeDeadlineSeconds is absent
    const podWithoutDeadline: KubeObject = {
      metadata: { name: 'p' },
      spec: { containers: [{ name: 'c', image: 'nginx' }] }
    };
    const s1 = spec.summarize(podWithoutDeadline, ctx);
    const unsetDeadline = s1[0].rows.filter(r => r.label === 'Active Deadline Seconds');
    expect(unsetDeadline).toHaveLength(1);
    expect(unsetDeadline[0].edit?.unset).toBe(true);
    expect(unsetDeadline[0].value).toBe('—');

    // When present
    const podWithDeadline: KubeObject = {
      metadata: { name: 'p' },
      spec: { activeDeadlineSeconds: 90, containers: [{ name: 'c', image: 'nginx' }] }
    };
    const s2 = spec.summarize(podWithDeadline, ctx);
    const setDeadline = s2[0].rows.filter(r => r.label === 'Active Deadline Seconds');
    expect(setDeadline).toHaveLength(1);
    expect(setDeadline[0].edit?.unset).toBeUndefined();
    expect(setDeadline[0].value).toBe('90s');
  });
});

describe('Deployment Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'Deployment')!;

  const sampleDeploy: KubeObject = {
    metadata: {
      name: 'sample-deploy',
      namespace: 'default',
      creationTimestamp: '2026-10-31T08:00:00Z'
    },
    spec: {
      replicas: 3,
      strategy: {
        type: 'RollingUpdate',
        rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' }
      },
      selector: { matchLabels: { app: 'web' } },
      minReadySeconds: 10,
      revisionHistoryLimit: 5,
      progressDeadlineSeconds: 600,
      paused: false,
      template: {
        spec: {
          serviceAccountName: 'web-sa',
          terminationGracePeriodSeconds: 30,
          priorityClassName: 'high-prio',
          containers: [{ name: 'web', image: 'nginx:alpine' }]
        }
      }
    },
    status: { readyReplicas: 3 }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleDeploy, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Replicas', type: 'int' },
      { label: 'Strategy', type: 'enum' },
      { label: 'Max Surge', type: 'intOrPercent' },
      { label: 'Max Unavailable', type: 'intOrPercent' },
      { label: 'Selector', type: 'string' },
      { label: 'Min Ready Seconds', type: 'int' },
      { label: 'Revision History Limit', type: 'int' },
      { label: 'Progress Deadline', type: 'int' },
      { label: 'Paused', type: 'bool' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleDeploy, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleDeploy, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason', () => {
    const sections = spec.summarize(sampleDeploy, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));
    expect(rowsByLabel.get('Selector')?.edit?.lockedReason).toBe(
      'A selector cannot be changed after creation'
    );
    expect(rowsByLabel.get('Replicas')?.edit?.lockedReason).toBeUndefined();
    expect(rowsByLabel.get('Strategy')?.edit?.lockedReason).toBeUndefined();

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === undefined)).toBe(true);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleDeploy, ctx);
    const derivedLabels = ['Created', 'Name', 'Namespace'];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      expect(row?.edit).toBeUndefined();
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalDeploy: KubeObject = {
      metadata: { name: 'd' },
      spec: {
        replicas: 1,
        strategy: { type: 'RollingUpdate' },
        selector: { matchLabels: { app: 'd' } }
      }
    };
    const s1 = spec.summarize(minimalDeploy, ctx);
    const unsetSurge = s1[0].rows.filter(r => r.label === 'Max Surge');
    expect(unsetSurge).toHaveLength(1);
    expect(unsetSurge[0].edit?.unset).toBe(true);

    const fullDeploy: KubeObject = {
      metadata: { name: 'd' },
      spec: {
        replicas: 1,
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '50%' } },
        selector: { matchLabels: { app: 'd' } }
      }
    };
    const s2 = spec.summarize(fullDeploy, ctx);
    const setSurge = s2[0].rows.filter(r => r.label === 'Max Surge');
    expect(setSurge).toHaveLength(1);
    expect(setSurge[0].edit?.unset).toBeUndefined();
    expect(setSurge[0].value).toBe('50%');
  });
});

describe('StatefulSet Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'StatefulSet')!;

  const sampleSts: KubeObject = {
    metadata: {
      name: 'sample-sts',
      namespace: 'default',
      creationTimestamp: '2026-10-30T12:00:00Z'
    },
    spec: {
      serviceName: 'sts-svc',
      podManagementPolicy: 'OrderedReady',
      updateStrategy: {
        type: 'RollingUpdate',
        rollingUpdate: { partition: 1 }
      },
      replicas: 3,
      selector: { matchLabels: { app: 'db' } },
      minReadySeconds: 5,
      revisionHistoryLimit: 10,
      template: {
        spec: {
          serviceAccountName: 'db-sa',
          terminationGracePeriodSeconds: 60,
          priorityClassName: 'db-prio',
          containers: [{ name: 'db', image: 'postgres:14' }]
        }
      }
    },
    status: { readyReplicas: 3 }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleSts, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Name', type: 'string' },
      { label: 'Pod Management Policy', type: 'string' },
      { label: 'Update Strategy', type: 'enum' },
      { label: 'Partition', type: 'int' },
      { label: 'Pods / Replicas', type: 'int' },
      { label: 'Selector', type: 'string' },
      { label: 'Min Ready Seconds', type: 'int' },
      { label: 'Revision History Limit', type: 'int' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleSts, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleSts, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason', () => {
    const sections = spec.summarize(sampleSts, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));
    expect(rowsByLabel.get('Service Name')?.edit?.lockedReason).toBe(
      'A StatefulSet serviceName cannot be changed after creation'
    );
    expect(rowsByLabel.get('Pod Management Policy')?.edit?.lockedReason).toBe(
      'Pod management policy cannot be changed after creation'
    );
    expect(rowsByLabel.get('Selector')?.edit?.lockedReason).toBe(
      'A selector cannot be changed after creation'
    );
    expect(rowsByLabel.get('Pods / Replicas')?.edit?.lockedReason).toBeUndefined();

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === undefined)).toBe(true);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleSts, ctx);
    const derivedLabels = ['Created', 'Name', 'Namespace', 'Status'];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      expect(row?.edit).toBeUndefined();
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalSts: KubeObject = {
      metadata: { name: 's' },
      spec: {
        serviceName: 's-svc',
        replicas: 1,
        updateStrategy: { type: 'RollingUpdate' },
        selector: { matchLabels: { app: 's' } }
      }
    };
    const s1 = spec.summarize(minimalSts, ctx);
    const unsetPartition = s1[0].rows.filter(r => r.label === 'Partition');
    expect(unsetPartition).toHaveLength(1);
    expect(unsetPartition[0].edit?.unset).toBe(true);

    const fullSts: KubeObject = {
      metadata: { name: 's' },
      spec: {
        serviceName: 's-svc',
        replicas: 1,
        updateStrategy: { type: 'RollingUpdate', rollingUpdate: { partition: 2 } },
        selector: { matchLabels: { app: 's' } }
      }
    };
    const s2 = spec.summarize(fullSts, ctx);
    const setPartition = s2[0].rows.filter(r => r.label === 'Partition');
    expect(setPartition).toHaveLength(1);
    expect(setPartition[0].edit?.unset).toBeUndefined();
    expect(setPartition[0].value).toBe('2');
  });
});

describe('DaemonSet Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'DaemonSet')!;

  const sampleDs: KubeObject = {
    metadata: {
      name: 'sample-ds',
      namespace: 'default',
      creationTimestamp: '2026-10-29T12:00:00Z'
    },
    spec: {
      updateStrategy: {
        type: 'RollingUpdate',
        rollingUpdate: { maxUnavailable: '10%', maxSurge: 1 }
      },
      selector: { matchLabels: { app: 'agent' } },
      minReadySeconds: 15,
      revisionHistoryLimit: 3,
      template: {
        spec: {
          serviceAccountName: 'agent-sa',
          terminationGracePeriodSeconds: 30,
          priorityClassName: 'system-node-critical',
          containers: [{ name: 'agent', image: 'datadog:7' }]
        }
      }
    },
    status: { numberReady: 4 }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleDs, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Update Strategy', type: 'enum' },
      { label: 'Max Unavailable', type: 'intOrPercent' },
      { label: 'Max Surge', type: 'intOrPercent' },
      { label: 'Selector', type: 'string' },
      { label: 'Min Ready Seconds', type: 'int' },
      { label: 'Revision History Limit', type: 'int' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleDs, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleDs, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason', () => {
    const sections = spec.summarize(sampleDs, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));
    expect(rowsByLabel.get('Selector')?.edit?.lockedReason).toBe(
      'A selector cannot be changed after creation'
    );
    expect(rowsByLabel.get('Update Strategy')?.edit?.lockedReason).toBeUndefined();

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === undefined)).toBe(true);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleDs, ctx);
    const derivedLabels = [
      'Created',
      'Name',
      'Namespace',
      'Pods / Scheduling',
      'Node Selector',
      'Status'
    ];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      expect(row?.edit).toBeUndefined();
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalDs: KubeObject = {
      metadata: { name: 'ds' },
      spec: {
        updateStrategy: { type: 'RollingUpdate' },
        selector: { matchLabels: { app: 'ds' } }
      }
    };
    const s1 = spec.summarize(minimalDs, ctx);
    const unsetMinReady = s1[0].rows.filter(r => r.label === 'Min Ready Seconds');
    expect(unsetMinReady).toHaveLength(1);
    expect(unsetMinReady[0].edit?.unset).toBe(true);

    const fullDs: KubeObject = {
      metadata: { name: 'ds' },
      spec: {
        updateStrategy: { type: 'RollingUpdate' },
        selector: { matchLabels: { app: 'ds' } },
        minReadySeconds: 8
      }
    };
    const s2 = spec.summarize(fullDs, ctx);
    const setMinReady = s2[0].rows.filter(r => r.label === 'Min Ready Seconds');
    expect(setMinReady).toHaveLength(1);
    expect(setMinReady[0].edit?.unset).toBeUndefined();
    expect(setMinReady[0].value).toBe('8s');
  });
});

describe('ReplicaSet Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'apps' && o.kind === 'ReplicaSet')!;

  const sampleRs: KubeObject = {
    metadata: {
      name: 'sample-rs',
      namespace: 'default',
      creationTimestamp: '2026-10-28T12:00:00Z'
    },
    spec: {
      replicas: 4,
      selector: { matchLabels: { app: 'frontend' } },
      minReadySeconds: 20,
      template: {
        spec: {
          serviceAccountName: 'frontend-sa',
          terminationGracePeriodSeconds: 30,
          priorityClassName: 'frontend-prio',
          containers: [{ name: 'frontend', image: 'app:v2' }]
        }
      }
    },
    status: { readyReplicas: 4 }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleRs, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Replicas', type: 'int' },
      { label: 'Selector', type: 'string' },
      { label: 'Min Ready Seconds', type: 'int' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleRs, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleRs, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason', () => {
    const sections = spec.summarize(sampleRs, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));
    expect(rowsByLabel.get('Selector')?.edit?.lockedReason).toBe(
      'A selector cannot be changed after creation'
    );
    expect(rowsByLabel.get('Replicas')?.edit?.lockedReason).toBeUndefined();

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === undefined)).toBe(true);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleRs, ctx);
    const derivedLabels = ['Created', 'Name', 'Namespace', 'Controlled By', 'Status'];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      if (row) {
        expect(row.edit).toBeUndefined();
      }
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalRs: KubeObject = {
      metadata: { name: 'rs' },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: 'rs' } }
      }
    };
    const s1 = spec.summarize(minimalRs, ctx);
    const unsetMinReady = s1[0].rows.filter(r => r.label === 'Min Ready Seconds');
    expect(unsetMinReady).toHaveLength(1);
    expect(unsetMinReady[0].edit?.unset).toBe(true);

    const fullRs: KubeObject = {
      metadata: { name: 'rs' },
      spec: {
        replicas: 1,
        selector: { matchLabels: { app: 'rs' } },
        minReadySeconds: 30
      }
    };
    const s2 = spec.summarize(fullRs, ctx);
    const setMinReady = s2[0].rows.filter(r => r.label === 'Min Ready Seconds');
    expect(setMinReady).toHaveLength(1);
    expect(setMinReady[0].edit?.unset).toBeUndefined();
    expect(setMinReady[0].value).toBe('30s');
  });
});

describe('Job Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'batch' && o.kind === 'Job')!;
  const jobLockedReason = "A job's pod template cannot be changed after creation";

  const sampleJob: KubeObject = {
    metadata: {
      name: 'sample-job',
      namespace: 'default',
      creationTimestamp: '2026-10-27T12:00:00Z'
    },
    spec: {
      completions: 2,
      parallelism: 2,
      backoffLimit: 4,
      activeDeadlineSeconds: 300,
      ttlSecondsAfterFinished: 600,
      suspend: false,
      completionMode: 'Indexed',
      selector: { matchLabels: { 'batch.kubernetes.io/job-name': 'sample-job' } },
      template: {
        spec: {
          serviceAccountName: 'job-sa',
          terminationGracePeriodSeconds: 15,
          priorityClassName: 'batch-prio',
          containers: [{ name: 'worker', image: 'busybox:latest' }]
        }
      }
    },
    status: { active: 1 }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleJob, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Completions', type: 'int' },
      { label: 'Parallelism', type: 'int' },
      { label: 'Backoff Limit', type: 'int' },
      { label: 'Active Deadline Seconds', type: 'int' },
      { label: 'TTL Seconds After Finished', type: 'int' },
      { label: 'Suspend', type: 'bool' },
      { label: 'Completion Mode', type: 'string' },
      { label: 'Selector', type: 'string' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleJob, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleJob, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts every immutable property has lockedReason and editable ones do not', () => {
    const sections = spec.summarize(sampleJob, ctx);
    const rowsByLabel = new Map(sections[0].rows.map(r => [r.label, r]));

    // Immutable Job fields
    expect(rowsByLabel.get('Completions')?.edit?.lockedReason).toBe(jobLockedReason);
    expect(rowsByLabel.get('Backoff Limit')?.edit?.lockedReason).toBe(jobLockedReason);
    expect(rowsByLabel.get('Completion Mode')?.edit?.lockedReason).toBe(jobLockedReason);
    expect(rowsByLabel.get('Selector')?.edit?.lockedReason).toBe(jobLockedReason);

    // Editable Job fields
    expect(rowsByLabel.get('Parallelism')?.edit?.lockedReason).toBeUndefined();
    expect(rowsByLabel.get('Active Deadline Seconds')?.edit?.lockedReason).toBeUndefined();
    expect(rowsByLabel.get('TTL Seconds After Finished')?.edit?.lockedReason).toBeUndefined();
    expect(rowsByLabel.get('Suspend')?.edit?.lockedReason).toBeUndefined();

    // Pod template rows on Job are all locked
    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === jobLockedReason)).toBe(true);

    // Container card on Job is locked
    const workerCard = sections.filter(s => s.group === 'Container worker');
    const workerImage = workerCard[0].rows.find(r => r.label === 'Image');
    expect(workerImage?.edit?.lockedReason).toBe(jobLockedReason);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleJob, ctx);
    const derivedLabels = [
      'Created',
      'Name',
      'Namespace',
      'Controlled By',
      'Pods Status',
      'Status'
    ];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      if (row) {
        expect(row.edit).toBeUndefined();
      }
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalJob: KubeObject = {
      metadata: { name: 'j' },
      spec: { completions: 1, selector: { matchLabels: { app: 'j' } } }
    };
    const s1 = spec.summarize(minimalJob, ctx);
    const unsetDeadline = s1[0].rows.filter(r => r.label === 'Active Deadline Seconds');
    expect(unsetDeadline).toHaveLength(1);
    expect(unsetDeadline[0].edit?.unset).toBe(true);

    const fullJob: KubeObject = {
      metadata: { name: 'j' },
      spec: {
        completions: 1,
        activeDeadlineSeconds: 180,
        selector: { matchLabels: { app: 'j' } }
      }
    };
    const s2 = spec.summarize(fullJob, ctx);
    const setDeadline = s2[0].rows.filter(r => r.label === 'Active Deadline Seconds');
    expect(setDeadline).toHaveLength(1);
    expect(setDeadline[0].edit?.unset).toBeUndefined();
    expect(setDeadline[0].value).toBe('180s');
  });
});

describe('CronJob Rule 7 editable overview descriptors', () => {
  const spec = WORKLOAD_OVERVIEWS.find(o => o.group === 'batch' && o.kind === 'CronJob')!;

  const sampleCronJob: KubeObject = {
    metadata: {
      name: 'sample-cronjob',
      namespace: 'default',
      creationTimestamp: '2026-10-31T12:00:00Z'
    },
    spec: {
      schedule: '*/5 * * * *',
      suspend: true,
      concurrencyPolicy: 'Replace',
      startingDeadlineSeconds: 200,
      successfulJobsHistoryLimit: 5,
      failedJobsHistoryLimit: 2,
      timeZone: 'UTC',
      jobTemplate: {
        spec: {
          template: {
            spec: {
              serviceAccountName: 'cron-sa',
              terminationGracePeriodSeconds: 20,
              priorityClassName: 'cron-prio',
              containers: [{ name: 'cron-app', image: 'busybox:latest' }]
            }
          }
        }
      }
    },
    status: { lastScheduleTime: '2026-10-31T11:55:00Z' }
  };

  it('(a) lists each row label that carries an edit and its control.type', () => {
    const sections = spec.summarize(sampleCronJob, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Schedule', type: 'string' },
      { label: 'Suspend', type: 'bool' },
      { label: 'Concurrency Policy', type: 'enum' },
      { label: 'Starting Deadline Seconds', type: 'int' },
      { label: 'Successful Jobs History Limit', type: 'int' },
      { label: 'Failed Jobs History Limit', type: 'int' },
      { label: 'Time Zone', type: 'string' }
    ]);

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual([
      { label: 'Service Account', type: 'string' },
      { label: 'Termination Grace Period', type: 'int' },
      { label: 'Priority Class', type: 'string' }
    ]);
  });

  it('(b) for every non-unset edit, asserts valueAtPath(sample, edit.path) !== undefined', () => {
    const sections = spec.summarize(sampleCronJob, ctx);
    const allRowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit && !r.edit.unset);
    expect(allRowsWithEdit.length).toBeGreaterThan(0);
    for (const row of allRowsWithEdit) {
      const val = valueAtPath(sampleCronJob, row.edit!.path);
      expect(
        val,
        `Field at path ${JSON.stringify(row.edit!.path)} for ${row.label}`
      ).not.toBeUndefined();
    }
  });

  it('(c) asserts no top-level CronJob properties are locked', () => {
    const sections = spec.summarize(sampleCronJob, ctx);
    const rowsWithEdit = sections[0].rows.filter(r => r.edit);
    for (const row of rowsWithEdit) {
      expect(row.edit?.lockedReason, `Row ${row.label} should not be locked`).toBeUndefined();
    }

    const podTemplateSec = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplateSec.rows.every(r => r.edit?.lockedReason === undefined)).toBe(true);
  });

  it('(d) asserts no row under Status/Conditions/Events or derived value has an edit', () => {
    const sections = spec.summarize(sampleCronJob, ctx);
    const derivedLabels = [
      'Name',
      'Namespace',
      'Active Jobs',
      'Last Schedule',
      'Next Execution',
      'Age'
    ];
    for (const label of derivedLabels) {
      const row = sections[0].rows.find(r => r.label === label);
      if (row) {
        expect(row.edit).toBeUndefined();
      }
    }
  });

  it('(e) asserts unset rows appear when absent and are replaced by normal row when present', () => {
    const minimalCj: KubeObject = {
      metadata: { name: 'cj' },
      spec: {
        schedule: '* * * * *'
      }
    };
    const s1 = spec.summarize(minimalCj, ctx);
    const unsetTz = s1[0].rows.filter(r => r.label === 'Time Zone');
    expect(unsetTz).toHaveLength(1);
    expect(unsetTz[0].edit?.unset).toBe(true);

    const fullCj: KubeObject = {
      metadata: { name: 'cj' },
      spec: {
        schedule: '* * * * *',
        timeZone: 'Europe/Paris'
      }
    };
    const s2 = spec.summarize(fullCj, ctx);
    const setTz = s2[0].rows.filter(r => r.label === 'Time Zone');
    expect(setTz).toHaveLength(1);
    expect(setTz[0].edit?.unset).toBeUndefined();
    expect(setTz[0].value).toBe('Europe/Paris');
  });
});
