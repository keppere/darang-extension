import { describe, expect, it } from 'vitest';
import {
  buildContainerSections,
  buildPodTemplateSections,
  formatAgeString,
  formatContainerLastState,
  formatContainerState,
  formatCreated,
  formatJobElapsed,
  getTemplateSpec,
  parseProbe,
  parseVolumeInfo,
  resolveVolumeLink,
  summarizeAffinity
} from './workloads.helpers';

describe('workloads.helpers', () => {
  it('formats age string and created timestamps', () => {
    const now = new Date('2026-11-01T12:00:00Z').getTime();
    expect(formatAgeString('2026-11-01T11:59:00Z', now)).toBe('1m');
    expect(formatAgeString(null, now)).toBe('-');
    expect(formatCreated('2026-11-01T10:00:00Z', now)).toContain('2h ago');
    expect(formatCreated(undefined, now)).toBe('—');
  });

  it('formats duration between two timestamps', () => {
    expect(formatJobElapsed('2026-11-01T10:00:00Z', '2026-11-01T10:00:45Z')).toBe('45s');
    expect(formatJobElapsed('2026-11-01T10:00:00Z', '2026-11-01T10:05:30Z')).toBe('5m 30s');
    expect(formatJobElapsed('2026-11-01T10:00:00Z', '2026-11-01T12:15:20Z')).toBe('2h 15m 20s');
    expect(formatJobElapsed(undefined, '2026-11-01T10:00:00Z')).toBeUndefined();
    expect(formatJobElapsed('2026-11-01T10:05:00Z', '2026-11-01T10:00:00Z')).toBeUndefined();
  });

  it('parses volume info with correct kinds and links', () => {
    const cmVol = { name: 'cm-vol', configMap: { name: 'my-cm' } };
    expect(parseVolumeInfo(cmVol, 'default')).toEqual({
      type: 'ConfigMap',
      source: 'my-cm',
      link: { kind: 'ConfigMap', name: 'my-cm', namespace: 'default' }
    });

    const secVol = { name: 'sec-vol', secret: { secretName: 'my-sec' } };
    expect(parseVolumeInfo(secVol, 'prod')).toEqual({
      type: 'Secret',
      source: 'my-sec',
      link: { kind: 'Secret', name: 'my-sec', namespace: 'prod' }
    });

    const pvcVol = { name: 'pvc-vol', persistentVolumeClaim: { claimName: 'my-pvc' } };
    expect(parseVolumeInfo(pvcVol)).toEqual({
      type: 'PersistentVolumeClaim',
      source: 'my-pvc',
      link: { kind: 'PersistentVolumeClaim', name: 'my-pvc' }
    });

    const emptyDirVol = { name: 'scratch', emptyDir: {} };
    expect(parseVolumeInfo(emptyDirVol)).toEqual({
      type: 'EmptyDir',
      source: '—'
    });

    const hostPathVol = { name: 'data', hostPath: { path: '/var/data' } };
    expect(parseVolumeInfo(hostPathVol)).toEqual({
      type: 'HostPath',
      source: '/var/data'
    });

    expect(resolveVolumeLink('sec-vol', [secVol], 'prod')).toEqual({
      kind: 'Secret',
      name: 'my-sec',
      namespace: 'prod'
    });
    expect(resolveVolumeLink('missing', [secVol], 'prod')).toBeUndefined();
  });

  it('summarizes node and pod affinity', () => {
    const affinity = {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {},
        preferredDuringSchedulingIgnoredDuringExecution: [{ weight: 1 }]
      },
      podAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: [{}]
      },
      podAntiAffinity: {
        preferredDuringSchedulingIgnoredDuringExecution: [{}]
      }
    };
    const rows = summarizeAffinity(affinity);
    expect(rows).toEqual([
      { label: 'Node Affinity', value: 'Required terms, 1 preferred terms' },
      { label: 'Pod Affinity', value: '1 required rules' },
      { label: 'Pod Anti-Affinity', value: '1 preferred rules' }
    ]);
  });

  it('extracts template spec from workload objects', () => {
    const deploy = {
      spec: { template: { spec: { containers: [{ name: 'web' }] } } }
    };
    expect(getTemplateSpec(deploy)?.containers).toEqual([{ name: 'web' }]);

    const cronJob = {
      spec: {
        jobTemplate: {
          spec: {
            template: { spec: { containers: [{ name: 'cron-worker' }] } }
          }
        }
      }
    };
    expect(getTemplateSpec(cronJob)?.containers).toEqual([{ name: 'cron-worker' }]);
    expect(getTemplateSpec({})).toBeUndefined();
  });

  it('formats container state and last state', () => {
    expect(formatContainerState({ running: { startedAt: '2026-11-01T10:00:00Z' } }, 'UTC')).toEqual(
      {
        text: 'Running (started: 2026-11-01 10:00:00)',
        tone: 'ok'
      }
    );
    expect(formatContainerState({ waiting: { reason: 'CrashLoopBackOff' } })).toEqual({
      text: 'Waiting (CrashLoopBackOff)',
      tone: 'error'
    });
    expect(formatContainerState({ terminated: { exitCode: 0, reason: 'Completed' } })).toEqual({
      text: 'Terminated (exit code 0, Completed)',
      tone: 'neutral'
    });
    expect(formatContainerState({ terminated: { exitCode: 137, reason: 'OOMKilled' } })).toEqual({
      text: 'Terminated (exit code 137, OOMKilled)',
      tone: 'error'
    });

    expect(
      formatContainerLastState({
        terminated: {
          exitCode: 1,
          reason: 'Error',
          startedAt: '10:00',
          finishedAt: '10:01'
        }
      })
    ).toBe('Terminated (exit code 1, Error, started: 10:00, finished: 10:01)');
  });

  it('parses probes correctly', () => {
    const httpProbe = {
      httpGet: { path: '/healthz', port: 8080 },
      initialDelaySeconds: 5,
      periodSeconds: 15
    };
    expect(parseProbe('Liveness', httpProbe)).toEqual([
      'Liveness',
      'HTTP',
      '/healthz on port 8080',
      '5s',
      '15s',
      '1s',
      '1',
      '3'
    ]);
  });

  it('builds full container sections including ports, env, envFrom, probes, mounts, securityContext and command', () => {
    const container = {
      name: 'app',
      image: 'app:v1',
      imagePullPolicy: 'Always',
      command: ['/bin/sh', '-c'],
      args: ['echo hello'],
      ports: [{ name: 'http', containerPort: 8080, protocol: 'TCP', hostPort: 80 }],
      env: [
        { name: 'PORT', value: '8080' },
        {
          name: 'DB_PASSWORD',
          valueFrom: { secretKeyRef: { name: 'db-secret', key: 'password' } }
        },
        {
          name: 'CONFIG_KEY',
          valueFrom: { configMapKeyRef: { name: 'app-cm', key: 'setting' } }
        }
      ],
      envFrom: [
        { configMapRef: { name: 'shared-cm' } },
        { secretRef: { name: 'shared-secret', optional: true } }
      ],
      resources: {
        requests: { cpu: '100m', memory: '128Mi' },
        limits: { cpu: '500m', memory: '512Mi' }
      },
      livenessProbe: {
        httpGet: { path: '/live', port: 8080 }
      },
      volumeMounts: [
        { name: 'config-volume', mountPath: '/etc/config', readOnly: true },
        { name: 'data-volume', mountPath: '/data', subPath: 'sub' }
      ],
      securityContext: {
        privileged: false,
        runAsUser: 1000,
        capabilities: { add: ['NET_BIND_SERVICE'] }
      }
    };

    const containerStatus = {
      ready: true,
      restartCount: 2,
      started: true,
      state: { running: { startedAt: '2026-11-01T10:00:00Z' } }
    };

    const podVolumes = [
      { name: 'config-volume', configMap: { name: 'app-cm' } },
      { name: 'data-volume', persistentVolumeClaim: { claimName: 'app-pvc' } }
    ];

    const sections = buildContainerSections({
      container,
      containerStatus,
      podVolumes,
      namespace: 'prod'
    });

    const groups = new Set(sections.map(s => s.group));
    expect(groups).toEqual(new Set(['Container app']));

    const titles = sections.map(s => s.title);
    expect(titles).toEqual([
      undefined, // Properties
      'Ports',
      'Environment',
      'Environment From',
      'Resources',
      'Probes',
      'Volume Mounts',
      'Security Context',
      'Command & Arguments'
    ]);

    // Check Environment table links and secret redaction
    const envSection = sections.find(s => s.title === 'Environment')!;
    expect(envSection.table?.headers).toEqual(['Name', 'Value', 'Source']);
    expect(envSection.table?.lines).toEqual([
      ['PORT', '8080', 'Value'],
      ['DB_PASSWORD', '—', 'Secret db-secret/password'],
      ['CONFIG_KEY', '—', 'ConfigMap app-cm/setting']
    ]);
    expect(envSection.table?.links).toEqual([
      [undefined, undefined, undefined],
      [undefined, undefined, { kind: 'Secret', name: 'db-secret', namespace: 'prod' }],
      [undefined, undefined, { kind: 'ConfigMap', name: 'app-cm', namespace: 'prod' }]
    ]);

    // Check Volume Mounts links
    const mountsSection = sections.find(s => s.title === 'Volume Mounts')!;
    expect(mountsSection.table?.lines).toEqual([
      ['config-volume', '/etc/config', '—', 'true'],
      ['data-volume', '/data', 'sub', 'false']
    ]);
    expect(mountsSection.table?.links).toEqual([
      [{ kind: 'ConfigMap', name: 'app-cm', namespace: 'prod' }, undefined, undefined, undefined],
      [
        { kind: 'PersistentVolumeClaim', name: 'app-pvc', namespace: 'prod' },
        undefined,
        undefined,
        undefined
      ]
    ]);
  });

  it('builds editable container sections with templatePath and lockedReason', () => {
    const container = {
      name: 'worker',
      image: 'worker:1.0',
      imagePullPolicy: 'IfNotPresent',
      ports: [{ name: 'metrics', containerPort: 9090, protocol: 'TCP' }],
      env: [
        { name: 'LOG_LEVEL', value: 'debug' },
        { name: 'SECRET', valueFrom: { secretKeyRef: { name: 'sec', key: 'k' } } }
      ],
      resources: {
        requests: { cpu: '100m' }
      },
      readinessProbe: {
        httpGet: { path: '/health', port: 9090 },
        initialDelaySeconds: 3
      },
      command: ['start.sh']
    };

    // 1. Fully editable container with templatePath
    const editableSections = buildContainerSections({
      container,
      containerType: 'container',
      templatePath: ['spec', 'template', 'spec']
    });

    const propSection = editableSections.find(s => s.title === undefined)!;
    const imgRow = propSection.rows.find(r => r.label === 'Image')!;
    expect(imgRow.edit).toEqual({
      path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'worker' }, 'image'],
      control: { type: 'string' }
    });

    const portsSection = editableSections.find(s => s.title === 'Ports')!;
    expect(portsSection.table?.edit).toBeDefined();
    expect(portsSection.table?.edit?.addable).toBe(true);
    expect(portsSection.table?.edit?.removable).toBe(true);

    const envSection = editableSections.find(s => s.title === 'Environment')!;
    expect(envSection.table?.edit).toBeDefined();
    expect(envSection.table?.edit?.key).toBe('name');
    expect(envSection.table?.edit?.lockedWhenItemHas).toEqual(['valueFrom']);
    expect(envSection.table?.edit?.columns[0]).toEqual({
      field: ['name'],
      control: { type: 'string' }
    });
    expect(envSection.table?.edit?.columns[1]).toEqual({
      field: ['value'],
      control: { type: 'string' }
    });

    const resSection = editableSections.find(s => s.title === 'Resources')!;
    expect(resSection.rows.find(r => r.label === 'CPU Request')?.edit).toEqual({
      path: [
        'spec',
        'template',
        'spec',
        'containers',
        { key: 'name', value: 'worker' },
        'resources',
        'requests',
        'cpu'
      ],
      control: { type: 'quantity' },
      clearable: true
    });
    expect(resSection.rows.find(r => r.label === 'Memory Request')?.edit?.unset).toBe(true);

    const probeSection = editableSections.find(s => s.title === 'Probes')!;
    expect(probeSection.rows.find(r => r.label === 'Readiness HTTP Path')?.edit).toEqual({
      path: [
        'spec',
        'template',
        'spec',
        'containers',
        { key: 'name', value: 'worker' },
        'readinessProbe',
        'httpGet',
        'path'
      ],
      control: { type: 'string' }
    });
    expect(probeSection.rows.find(r => r.label === 'Readiness Initial Delay')?.edit).toEqual({
      path: [
        'spec',
        'template',
        'spec',
        'containers',
        { key: 'name', value: 'worker' },
        'readinessProbe',
        'initialDelaySeconds'
      ],
      control: { type: 'int', min: 0 },
      clearable: true
    });
    expect(probeSection.rows.find(r => r.label === 'Readiness Period')?.edit?.unset).toBe(true);

    const cmdSection = editableSections.find(s => s.title === 'Command & Arguments')!;
    expect(cmdSection.rows.find(r => r.label === 'Command')?.edit).toEqual({
      path: ['spec', 'template', 'spec', 'containers', { key: 'name', value: 'worker' }, 'command'],
      control: { type: 'stringList' },
      clearable: true
    });
    expect(cmdSection.rows.find(r => r.label === 'Args')?.edit?.unset).toBe(true);

    // 2. Locked container (e.g. Job)
    const lockedReason = "A job's pod template cannot be changed after creation";
    const lockedSections = buildContainerSections({
      container,
      containerType: 'container',
      templatePath: ['spec', 'template', 'spec'],
      lockedReason
    });

    const lockedProp = lockedSections.find(s => s.title === undefined)!;
    expect(lockedProp.rows.find(r => r.label === 'Image')?.edit?.lockedReason).toBe(lockedReason);

    const lockedPorts = lockedSections.find(s => s.title === 'Ports')!;
    expect(lockedPorts.table?.edit).toBeUndefined();

    const lockedEnv = lockedSections.find(s => s.title === 'Environment')!;
    expect(lockedEnv.table?.edit).toBeUndefined();

    const lockedRes = lockedSections.find(s => s.title === 'Resources')!;
    expect(lockedRes.rows.find(r => r.label === 'CPU Request')?.edit?.lockedReason).toBe(
      lockedReason
    );
    expect(lockedRes.rows.find(r => r.label === 'Memory Request')).toBeUndefined();
  });

  it('builds editable and locked pod template sections', () => {
    // 1. Fully populated and editable template
    const templateSpec = {
      serviceAccountName: 'app-sa',
      terminationGracePeriodSeconds: 45,
      priorityClassName: 'high-priority',
      nodeSelector: { 'topology.kubernetes.io/zone': 'us-east-1a' },
      tolerations: [
        {
          key: 'dedicated',
          operator: 'Equal',
          value: 'special',
          effect: 'NoSchedule',
          tolerationSeconds: 300
        }
      ]
    };

    const sections = buildPodTemplateSections({
      templateSpec,
      templatePath: ['spec', 'template', 'spec'],
      namespace: 'production'
    });

    const podTemplate = sections.find(s => s.title === 'Pod Template')!;
    expect(podTemplate).toBeDefined();
    expect(podTemplate.rows).toEqual([
      {
        label: 'Service Account',
        value: 'app-sa',
        mono: true,
        link: { kind: 'ServiceAccount', name: 'app-sa', namespace: 'production' },
        edit: {
          path: ['spec', 'template', 'spec', 'serviceAccountName'],
          control: { type: 'string' },
          clearable: true
        }
      },
      {
        label: 'Termination Grace Period',
        value: '45s',
        edit: {
          path: ['spec', 'template', 'spec', 'terminationGracePeriodSeconds'],
          control: { type: 'int', min: 0 },
          clearable: true
        }
      },
      {
        label: 'Priority Class',
        value: 'high-priority',
        mono: true,
        link: { kind: 'PriorityClass', name: 'high-priority' },
        edit: {
          path: ['spec', 'template', 'spec', 'priorityClassName'],
          control: { type: 'string' },
          clearable: true
        }
      }
    ]);

    const nodeSelectorSec = sections.find(s => s.title === 'Node Selector')!;
    expect(nodeSelectorSec).toBeDefined();
    expect(nodeSelectorSec.mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });
    expect(nodeSelectorSec.rows).toEqual([
      { label: 'topology.kubernetes.io/zone', value: 'us-east-1a', mono: true }
    ]);

    const tolerationsSec = sections.find(s => s.title === 'Tolerations')!;
    expect(tolerationsSec).toBeDefined();
    expect(tolerationsSec.table?.headers).toEqual([
      'Key',
      'Operator',
      'Value',
      'Effect',
      'Seconds'
    ]);
    expect(tolerationsSec.table?.lines).toEqual([
      ['dedicated', 'Equal', 'special', 'NoSchedule', '300']
    ]);
    expect(tolerationsSec.table?.edit).toEqual({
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

    // 2. Empty template (unset rows and empty node selector with mapEdit)
    const emptySections = buildPodTemplateSections({
      templateSpec: {},
      templatePath: ['spec', 'template', 'spec']
    });

    const emptyPodTemplate = emptySections.find(s => s.title === 'Pod Template')!;
    expect(emptyPodTemplate.rows.map(r => [r.label, r.value, r.edit?.unset])).toEqual([
      ['Service Account', '—', true],
      ['Termination Grace Period', '—', true],
      ['Priority Class', '—', true]
    ]);

    const emptyNodeSelector = emptySections.find(s => s.title === 'Node Selector')!;
    expect(emptyNodeSelector.rows).toEqual([]);
    expect(emptyNodeSelector.mapEdit).toEqual({
      path: ['spec', 'template', 'spec', 'nodeSelector'],
      label: 'Node Selector'
    });
    // Editable and empty: the section is there so a first toleration can be added.
    const emptyTolerations = emptySections.find(s => s.title === 'Tolerations')!;
    expect(emptyTolerations.table?.lines).toEqual([]);
    expect(emptyTolerations.table?.edit?.addable).toBe(true);

    // 3. Locked template (Job)
    const lockedReason = "A job's pod template cannot be changed after creation";
    const lockedSections = buildPodTemplateSections({
      templateSpec,
      templatePath: ['spec', 'template', 'spec'],
      lockedReason
    });

    const lockedPodTemplate = lockedSections.find(s => s.title === 'Pod Template')!;
    expect(lockedPodTemplate.rows.every(r => r.edit?.lockedReason === lockedReason)).toBe(true);

    const lockedNodeSelector = lockedSections.find(s => s.title === 'Node Selector')!;
    expect(lockedNodeSelector.mapEdit).toBeUndefined();

    const lockedTolerations = lockedSections.find(s => s.title === 'Tolerations')!;
    expect(lockedTolerations.table?.edit).toBeUndefined();
  });
});
