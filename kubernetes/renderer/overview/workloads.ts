import { computePodStatus, formatAge, formatSelector } from '../columns/workloads.helpers';
import type { KindOverview, OverviewRow, OverviewSection } from './types';
import { formatKubeTime, kubeTimeTitle } from '../kubeTime';
import {
  buildContainerSections,
  buildPodTemplateSections,
  formatJobElapsed,
  getTemplateSpec,
  parseVolumeInfo,
  summarizeAffinity
} from './workloads.helpers';
import {
  CRONJOB_TEMPLATE_SPEC,
  editBool,
  editEnum,
  editInt,
  editIntOrPercent,
  editLocked,
  editString,
  tableEdit,
  TEMPLATE_SPEC,
  unsetRow
} from './editHelpers';

const POD_LOCKED = "A pod's spec cannot be changed after it is created; edit its owner.";
const JOB_TEMPLATE_LOCKED = "A job's pod template cannot be changed after creation";
const SELECTOR_LOCKED = 'A selector cannot be changed after creation';

/** Pod, Deployment, StatefulSet, DaemonSet, ReplicaSet, Job, CronJob. */
export const WORKLOAD_OVERVIEWS: KindOverview[] = [
  // ── Pod ──────────────────────────────────────────────────────────
  {
    group: '',
    kind: 'Pod',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const podStatus = computePodStatus(obj);
      const podTone: 'ok' | 'warn' | 'error' =
        podStatus === 'Running' || podStatus === 'Succeeded' || podStatus === 'Completed'
          ? 'ok'
          : podStatus === 'Pending' ||
              podStatus === 'ContainerCreating' ||
              podStatus === 'PodInitializing'
            ? 'warn'
            : 'error';

      const podIPsArr = Array.isArray(status.podIPs)
        ? (status.podIPs as Array<Record<string, unknown>>)
        : [];
      const podIPsStr =
        podIPsArr
          .map(ipObj => (typeof ipObj?.ip === 'string' ? ipObj.ip : ''))
          .filter(Boolean)
          .join(', ') ||
        (typeof status.podIP === 'string' ? status.podIP : '') ||
        '—';

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const ownerRefs = Array.isArray(metadata.ownerReferences)
        ? (metadata.ownerReferences as Array<Record<string, unknown>>)
        : [];
      const primaryOwner = ownerRefs[0];

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        }
      ];

      if (
        primaryOwner &&
        typeof primaryOwner.kind === 'string' &&
        typeof primaryOwner.name === 'string'
      ) {
        propsRows.push({
          label: 'Controlled By',
          value: `${primaryOwner.kind} ${primaryOwner.name}`,
          mono: true,
          link: {
            kind: primaryOwner.kind,
            name: primaryOwner.name,
            ...(namespace ? { namespace } : {})
          }
        });
      }

      propsRows.push({ label: 'Status', value: podStatus, tone: podTone });

      if (typeof spec.nodeName === 'string' && spec.nodeName) {
        propsRows.push({
          label: 'Node',
          value: spec.nodeName,
          mono: true,
          link: { kind: 'Node', name: spec.nodeName },
          edit: editLocked(['spec', 'nodeName'], { type: 'string' }, POD_LOCKED)
        });
      }

      if (typeof status.podIP === 'string' && status.podIP) {
        propsRows.push({ label: 'Pod IP', value: status.podIP, mono: true });
      }

      propsRows.push({ label: 'Pod IPs', value: podIPsStr });

      if (typeof status.hostIP === 'string' && status.hostIP) {
        propsRows.push({ label: 'Host IP', value: status.hostIP, mono: true });
      }

      if (typeof spec.serviceAccountName === 'string' && spec.serviceAccountName) {
        propsRows.push({
          label: 'Service Account',
          value: spec.serviceAccountName,
          mono: true,
          link: {
            kind: 'ServiceAccount',
            name: spec.serviceAccountName,
            ...(namespace ? { namespace } : {})
          },
          edit: editLocked(['spec', 'serviceAccountName'], { type: 'string' }, POD_LOCKED)
        });
      }

      propsRows.push({
        label: 'QoS Class',
        value: typeof status.qosClass === 'string' && status.qosClass ? status.qosClass : '—'
      });

      if (typeof spec.priorityClassName === 'string' && spec.priorityClassName) {
        propsRows.push({
          label: 'Priority Class',
          value: spec.priorityClassName,
          mono: true,
          link: { kind: 'PriorityClass', name: spec.priorityClassName },
          edit: editLocked(['spec', 'priorityClassName'], { type: 'string' }, POD_LOCKED)
        });
      }

      if (typeof spec.runtimeClassName === 'string' && spec.runtimeClassName) {
        propsRows.push({
          label: 'Runtime Class',
          value: spec.runtimeClassName,
          mono: true,
          link: { kind: 'RuntimeClass', name: spec.runtimeClassName },
          edit: editLocked(['spec', 'runtimeClassName'], { type: 'string' }, POD_LOCKED)
        });
      }

      if (typeof spec.restartPolicy === 'string' && spec.restartPolicy) {
        propsRows.push({
          label: 'Restart Policy',
          value: spec.restartPolicy,
          edit: editLocked(
            ['spec', 'restartPolicy'],
            { type: 'enum', options: ['Always', 'OnFailure', 'Never'] },
            POD_LOCKED
          )
        });
      }

      if (typeof spec.dnsPolicy === 'string' && spec.dnsPolicy) {
        propsRows.push({
          label: 'DNS Policy',
          value: spec.dnsPolicy,
          edit: editLocked(['spec', 'dnsPolicy'], { type: 'string' }, POD_LOCKED)
        });
      }

      if (spec.activeDeadlineSeconds !== undefined) {
        propsRows.push({
          label: 'Active Deadline Seconds',
          value: `${spec.activeDeadlineSeconds}s`,
          edit: editInt(['spec', 'activeDeadlineSeconds'], { clearable: true, min: 1 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Active Deadline Seconds',
            editInt(['spec', 'activeDeadlineSeconds'], { clearable: true, min: 1 })
          )
        );
      }

      if (spec.terminationGracePeriodSeconds !== undefined) {
        propsRows.push({
          label: 'Termination Grace Period Seconds',
          value: `${spec.terminationGracePeriodSeconds}s`,
          edit: editLocked(
            ['spec', 'terminationGracePeriodSeconds'],
            { type: 'int', min: 0 },
            POD_LOCKED
          )
        });
      }

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const containers = Array.isArray(spec.containers)
        ? (spec.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(spec.initContainers)
        ? (spec.initContainers as Array<Record<string, unknown>>)
        : [];
      const ephemeralContainers = Array.isArray(spec.ephemeralContainers)
        ? (spec.ephemeralContainers as Array<Record<string, unknown>>)
        : [];

      const containerStatuses = Array.isArray(status.containerStatuses)
        ? (status.containerStatuses as Array<Record<string, unknown>>)
        : [];
      const initContainerStatuses = Array.isArray(status.initContainerStatuses)
        ? (status.initContainerStatuses as Array<Record<string, unknown>>)
        : [];
      const ephemeralContainerStatuses = Array.isArray(status.ephemeralContainerStatuses)
        ? (status.ephemeralContainerStatuses as Array<Record<string, unknown>>)
        : [];

      // Containers summary table: Name link-less · Image · State (status) · Ready · Restarts (number) · Age
      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image', 'State', 'Ready', 'Restarts', 'Age'],
            kinds: ['text', 'text', 'status', 'text', 'number', 'age'],
            lines: containers.map(c => {
              const name = typeof c?.name === 'string' ? c.name : '—';
              const image = typeof c?.image === 'string' ? c.image : '—';
              const st = containerStatuses.find(cs => cs?.name === c?.name);
              const ready = st ? (st.ready ? 'True' : 'False') : 'False';
              const restarts = String(typeof st?.restartCount === 'number' ? st.restartCount : 0);

              let stateText = 'Unknown';
              const stateObj = st?.state as Record<string, unknown> | undefined;
              if (stateObj?.running) {
                stateText = 'Running';
              } else if (stateObj?.waiting) {
                const w = stateObj.waiting as Record<string, unknown>;
                stateText = typeof w.reason === 'string' ? w.reason : 'Waiting';
              } else if (stateObj?.terminated) {
                const t = stateObj.terminated as Record<string, unknown>;
                stateText = typeof t.reason === 'string' ? t.reason : 'Terminated';
              }

              const runningState = stateObj?.running as Record<string, unknown> | undefined;
              const startedAt =
                typeof runningState?.startedAt === 'string'
                  ? runningState.startedAt
                  : typeof metadata.creationTimestamp === 'string'
                    ? metadata.creationTimestamp
                    : '';

              return [name, image, stateText, ready, restarts, startedAt];
            })
          }
        });
      }

      // Tolerations
      const tolerations = Array.isArray(spec.tolerations)
        ? (spec.tolerations as Array<Record<string, unknown>>)
        : [];
      sections.push({
        title: 'Tolerations',
        rows: [],
        table: {
          headers: ['Key', 'Operator', 'Value', 'Effect', 'Seconds'],
          kinds: ['text', 'text', 'text', 'text', 'number'],
          lines: tolerations.map(t => [
            typeof t?.key === 'string' && t.key ? t.key : '—',
            typeof t?.operator === 'string' && t.operator ? t.operator : '—',
            typeof t?.value === 'string' && t.value ? t.value : '—',
            typeof t?.effect === 'string' && t.effect ? t.effect : '—',
            t?.tolerationSeconds !== undefined ? String(t.tolerationSeconds) : '—'
          ]),
          edit: tableEdit({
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
          })
        }
      });

      // Node Selector
      if (spec.nodeSelector && typeof spec.nodeSelector === 'object') {
        const selEntries = Object.entries(spec.nodeSelector as Record<string, unknown>);
        if (selEntries.length > 0) {
          sections.push({
            title: 'Node Selector',
            rows: selEntries.map(([k, v]) => ({
              label: k,
              value: String(v),
              mono: true
            }))
          });
        }
      }

      // Affinity (summarised as rows)
      if (spec.affinity && typeof spec.affinity === 'object') {
        const affRows = summarizeAffinity(spec.affinity as Record<string, unknown>);
        if (affRows.length > 0) {
          sections.push({
            title: 'Affinity',
            rows: affRows
          });
        }
      }

      // Volumes: Name · Type · Source with a link
      const volumes = Array.isArray(spec.volumes)
        ? (spec.volumes as Array<Record<string, unknown>>)
        : [];
      if (volumes.length > 0) {
        sections.push({
          title: 'Volumes',
          rows: [],
          table: {
            headers: ['Name', 'Type', 'Source'],
            kinds: ['text', 'text', 'link'],
            lines: volumes.map(v => {
              const info = parseVolumeInfo(v || {}, namespace);
              return [typeof v?.name === 'string' && v.name ? v.name : '—', info.type, info.source];
            }),
            links: volumes.map(v => {
              const info = parseVolumeInfo(v || {}, namespace);
              return [undefined, undefined, info.link];
            })
          }
        });
      }

      // Image Pull Secrets (links)
      const imagePullSecrets = Array.isArray(spec.imagePullSecrets)
        ? (spec.imagePullSecrets as Array<Record<string, unknown>>)
        : [];
      if (imagePullSecrets.length > 0) {
        sections.push({
          title: 'Image Pull Secrets',
          rows: imagePullSecrets.map(s => {
            const sName = typeof s?.name === 'string' ? s.name : '—';
            return {
              label: 'Secret',
              value: sName,
              mono: true,
              link:
                sName !== '—'
                  ? { kind: 'Secret', name: sName, ...(namespace ? { namespace } : {}) }
                  : undefined
            };
          })
        });
      }

      // Per-container content (group cards per container)
      initContainers.forEach(c => {
        const st = initContainerStatuses.find(cs => cs?.name === c?.name);
        const containerSections = buildContainerSections({
          container: c,
          containerStatus: st,
          podVolumes: volumes,
          namespace,
          containerType: 'init',
          zone: ctx.zone,
          templatePath: ['spec'],
          lockedReason: POD_LOCKED
        });
        sections.push(...containerSections);
      });

      containers.forEach(c => {
        const st = containerStatuses.find(cs => cs?.name === c?.name);
        const containerSections = buildContainerSections({
          container: c,
          containerStatus: st,
          podVolumes: volumes,
          namespace,
          containerType: 'container',
          zone: ctx.zone,
          templatePath: ['spec'],
          lockedReason: POD_LOCKED
        });
        sections.push(...containerSections);
      });

      ephemeralContainers.forEach(c => {
        const st = ephemeralContainerStatuses.find(cs => cs?.name === c?.name);
        const containerSections = buildContainerSections({
          container: c,
          containerStatus: st,
          podVolumes: volumes,
          namespace,
          containerType: 'ephemeral',
          zone: ctx.zone,
          templatePath: ['spec'],
          lockedReason: POD_LOCKED
        });
        sections.push(...containerSections);
      });

      return sections;
    }
  },

  // ── Deployment ───────────────────────────────────────────────────
  {
    group: 'apps',
    kind: 'Deployment',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const desired = typeof spec.replicas === 'number' ? spec.replicas : 0;
      const ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
      const updated = typeof status.updatedReplicas === 'number' ? status.updatedReplicas : 0;
      const available = typeof status.availableReplicas === 'number' ? status.availableReplicas : 0;
      const unavailable =
        typeof status.unavailableReplicas === 'number' ? status.unavailableReplicas : 0;

      const strategy = (spec.strategy as Record<string, unknown> | undefined) || {};
      const strategyType = typeof strategy.type === 'string' ? strategy.type : 'RollingUpdate';
      const rollingUpdate =
        strategyType === 'RollingUpdate'
          ? (strategy.rollingUpdate as Record<string, unknown> | undefined)
          : undefined;

      const unavailableStr = unavailable > 0 ? `, ${unavailable} unavailable` : '';
      const replicasValue = `${ready} / ${desired} ready (${updated} updated, ${available} available${unavailableStr})`;
      const replicasTone: 'ok' | 'warn' | 'error' =
        desired > 0 && ready >= desired ? 'ok' : ready === 0 && desired > 0 ? 'error' : 'warn';

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        },
        {
          label: 'Replicas',
          value: replicasValue,
          tone: replicasTone,
          edit: editInt(['spec', 'replicas'], { min: 0 })
        },
        {
          label: 'Strategy',
          value: strategyType,
          edit: editEnum(['spec', 'strategy', 'type'], ['RollingUpdate', 'Recreate'])
        }
      ];

      if (strategyType === 'RollingUpdate') {
        if (rollingUpdate && rollingUpdate.maxSurge !== undefined) {
          propsRows.push({
            label: 'Max Surge',
            value: String(rollingUpdate.maxSurge),
            edit: editIntOrPercent(['spec', 'strategy', 'rollingUpdate', 'maxSurge'], {
              clearable: true
            })
          });
        } else if (obj.spec !== undefined) {
          propsRows.push(
            unsetRow(
              'Max Surge',
              editIntOrPercent(['spec', 'strategy', 'rollingUpdate', 'maxSurge'], {
                clearable: true
              })
            )
          );
        }
        if (rollingUpdate && rollingUpdate.maxUnavailable !== undefined) {
          propsRows.push({
            label: 'Max Unavailable',
            value: String(rollingUpdate.maxUnavailable),
            edit: editIntOrPercent(['spec', 'strategy', 'rollingUpdate', 'maxUnavailable'], {
              clearable: true
            })
          });
        } else if (obj.spec !== undefined) {
          propsRows.push(
            unsetRow(
              'Max Unavailable',
              editIntOrPercent(['spec', 'strategy', 'rollingUpdate', 'maxUnavailable'], {
                clearable: true
              })
            )
          );
        }
      }

      propsRows.push({
        label: 'Selector',
        value: formatSelector(spec.selector),
        mono: true,
        edit: editLocked(['spec', 'selector'], { type: 'string' }, SELECTOR_LOCKED)
      });

      if (spec.minReadySeconds !== undefined) {
        propsRows.push({
          label: 'Min Ready Seconds',
          value: `${spec.minReadySeconds}s`,
          edit: editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Min Ready Seconds',
            editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.revisionHistoryLimit !== undefined) {
        propsRows.push({
          label: 'Revision History Limit',
          value: String(spec.revisionHistoryLimit),
          edit: editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Revision History Limit',
            editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.progressDeadlineSeconds !== undefined) {
        propsRows.push({
          label: 'Progress Deadline',
          value: `${spec.progressDeadlineSeconds}s`,
          edit: editInt(['spec', 'progressDeadlineSeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Progress Deadline',
            editInt(['spec', 'progressDeadlineSeconds'], { clearable: true, min: 0 })
          )
        );
      }
      if (typeof spec.paused === 'boolean') {
        propsRows.push({
          label: 'Paused',
          value: String(spec.paused),
          tone: spec.paused ? 'warn' : undefined,
          edit: editBool(['spec', 'paused'], { clearable: true })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(unsetRow('Paused', editBool(['spec', 'paused'], { clearable: true })));
      }

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const templateSpec = getTemplateSpec(obj);
      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image', 'Ports'],
            kinds: ['text', 'text', 'text'],
            lines: containers.map(c => [
              typeof c?.name === 'string' && c.name ? c.name : '—',
              typeof c?.image === 'string' && c.image ? c.image : '—',
              Array.isArray(c?.ports)
                ? (c.ports as Array<Record<string, unknown>>)
                    .map(p => `${p.containerPort ?? ''}/${(p.protocol as string) || 'TCP'}`)
                    .join(', ') || '—'
                : '—'
            ])
          }
        });
      }

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: TEMPLATE_SPEC,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      return sections;
    }
  },

  // ── StatefulSet ──────────────────────────────────────────────────
  {
    group: 'apps',
    kind: 'StatefulSet',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const replicas = typeof spec.replicas === 'number' ? spec.replicas : 0;
      const readyReplicas = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
      const currentReplicas =
        typeof status.currentReplicas === 'number' ? status.currentReplicas : 0;
      const updatedReplicas =
        typeof status.updatedReplicas === 'number' ? status.updatedReplicas : 0;
      const isReady = replicas > 0 ? readyReplicas >= replicas : true;

      const serviceName =
        typeof spec.serviceName === 'string' && spec.serviceName ? spec.serviceName : '—';
      const updateStrategy = (spec.updateStrategy as Record<string, unknown> | undefined) || {};
      const updateStrategyType =
        typeof updateStrategy.type === 'string' ? updateStrategy.type : 'RollingUpdate';
      const rollingUpdate = updateStrategy.rollingUpdate as Record<string, unknown> | undefined;

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        },
        {
          label: 'Service Name',
          value: serviceName,
          mono: true,
          ...(serviceName !== '—'
            ? {
                link: {
                  kind: 'Service',
                  name: serviceName,
                  ...(namespace ? { namespace } : {})
                }
              }
            : {}),
          edit: editLocked(
            ['spec', 'serviceName'],
            { type: 'string' },
            'A StatefulSet serviceName cannot be changed after creation'
          )
        }
      ];

      if (typeof spec.podManagementPolicy === 'string' && spec.podManagementPolicy) {
        propsRows.push({
          label: 'Pod Management Policy',
          value: spec.podManagementPolicy,
          edit: editLocked(
            ['spec', 'podManagementPolicy'],
            { type: 'string' },
            'Pod management policy cannot be changed after creation'
          )
        });
      }

      propsRows.push({
        label: 'Update Strategy',
        value: updateStrategyType,
        edit: editEnum(['spec', 'updateStrategy', 'type'], ['RollingUpdate', 'OnDelete'])
      });

      if (updateStrategyType === 'RollingUpdate') {
        if (rollingUpdate && rollingUpdate.partition !== undefined) {
          propsRows.push({
            label: 'Partition',
            value: String(rollingUpdate.partition),
            edit: editInt(['spec', 'updateStrategy', 'rollingUpdate', 'partition'], {
              clearable: true,
              min: 0
            })
          });
        } else if (obj.spec !== undefined) {
          propsRows.push(
            unsetRow(
              'Partition',
              editInt(['spec', 'updateStrategy', 'rollingUpdate', 'partition'], {
                clearable: true,
                min: 0
              })
            )
          );
        }
      }

      propsRows.push(
        {
          label: 'Pods / Replicas',
          value: `Ready: ${readyReplicas}/${replicas} (Desired Replicas: ${replicas}, Current: ${currentReplicas}, Updated: ${updatedReplicas})`,
          edit: editInt(['spec', 'replicas'], { min: 0 })
        },
        {
          label: 'Selector',
          value: formatSelector(spec.selector),
          mono: true,
          edit: editLocked(['spec', 'selector'], { type: 'string' }, SELECTOR_LOCKED)
        }
      );

      if (spec.minReadySeconds !== undefined) {
        propsRows.push({
          label: 'Min Ready Seconds',
          value: `${spec.minReadySeconds}s`,
          edit: editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Min Ready Seconds',
            editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.revisionHistoryLimit !== undefined) {
        propsRows.push({
          label: 'Revision History Limit',
          value: String(spec.revisionHistoryLimit),
          edit: editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Revision History Limit',
            editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
          )
        );
      }

      propsRows.push({
        label: 'Status',
        value: isReady ? 'Running' : 'Degraded',
        tone: isReady ? 'ok' : 'warn'
      });

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const volumeClaims = Array.isArray(spec.volumeClaimTemplates)
        ? (spec.volumeClaimTemplates as Array<Record<string, unknown>>)
        : [];
      if (volumeClaims.length > 0) {
        sections.push({
          title: 'Volume Claim Templates',
          rows: [],
          table: {
            headers: ['Name', 'Storage', 'Storage Class'],
            kinds: ['text', 'text', 'link'],
            lines: volumeClaims.map(vc => {
              const vcMeta = (vc.metadata as Record<string, unknown> | undefined) || {};
              const vcSpec = (vc.spec as Record<string, unknown> | undefined) || {};
              const resources = (vcSpec.resources as Record<string, unknown> | undefined) || {};
              const requests = (resources.requests as Record<string, unknown> | undefined) || {};
              return [
                typeof vcMeta.name === 'string' && vcMeta.name ? vcMeta.name : '—',
                typeof requests.storage === 'string' && requests.storage ? requests.storage : '—',
                typeof vcSpec.storageClassName === 'string' && vcSpec.storageClassName
                  ? vcSpec.storageClassName
                  : 'default'
              ];
            }),
            links: volumeClaims.map(vc => {
              const vcSpec = (vc.spec as Record<string, unknown> | undefined) || {};
              const sc =
                typeof vcSpec.storageClassName === 'string' && vcSpec.storageClassName
                  ? vcSpec.storageClassName
                  : '';
              return [
                undefined,
                undefined,
                sc && sc !== 'default' ? { kind: 'StorageClass', name: sc } : undefined
              ];
            })
          }
        });
      }

      const templateSpec = getTemplateSpec(obj);
      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image', 'Ports'],
            kinds: ['text', 'text', 'text'],
            lines: containers.map(c => [
              typeof c?.name === 'string' && c.name ? c.name : '—',
              typeof c?.image === 'string' && c.image ? c.image : '—',
              Array.isArray(c?.ports)
                ? (c.ports as Array<Record<string, unknown>>)
                    .map(p => `${p.containerPort ?? ''}/${(p.protocol as string) || 'TCP'}`)
                    .join(', ') || '—'
                : '—'
            ])
          }
        });
      }

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: TEMPLATE_SPEC,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      return sections;
    }
  },

  // ── DaemonSet ────────────────────────────────────────────────────
  {
    group: 'apps',
    kind: 'DaemonSet',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const desired =
        typeof status.desiredNumberScheduled === 'number' ? status.desiredNumberScheduled : 0;
      const current =
        typeof status.currentNumberScheduled === 'number' ? status.currentNumberScheduled : 0;
      const ready = typeof status.numberReady === 'number' ? status.numberReady : 0;
      const upToDate =
        typeof status.updatedNumberScheduled === 'number' ? status.updatedNumberScheduled : 0;
      const available = typeof status.numberAvailable === 'number' ? status.numberAvailable : 0;
      const misscheduled =
        typeof status.numberMisscheduled === 'number' ? status.numberMisscheduled : 0;
      const isReady = desired > 0 ? ready >= desired : true;

      const templateSpec = getTemplateSpec(obj);
      const nodeSelectorObj =
        (templateSpec?.nodeSelector as Record<string, string> | undefined) || {};
      const nodeSelector =
        Object.entries(nodeSelectorObj)
          .map(([k, v]) => `${k}=${v}`)
          .join(', ') || '—';

      const updateStrategy = (spec.updateStrategy as Record<string, unknown> | undefined) || {};
      const updateStrategyType =
        typeof updateStrategy.type === 'string' ? updateStrategy.type : 'RollingUpdate';

      const misscheduledStr = misscheduled > 0 ? `, ${misscheduled} misscheduled` : '';
      const schedulingValue = `${desired} desired, ${current} current, ${ready} ready, ${upToDate} up-to-date, ${available} available${misscheduledStr}`;

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        },
        {
          label: 'Update Strategy',
          value: updateStrategyType,
          edit: editEnum(['spec', 'updateStrategy', 'type'], ['RollingUpdate', 'OnDelete'])
        }
      ];

      const rollingUpdate = updateStrategy.rollingUpdate as Record<string, unknown> | undefined;
      if (updateStrategyType === 'RollingUpdate') {
        if (rollingUpdate && rollingUpdate.maxUnavailable !== undefined) {
          propsRows.push({
            label: 'Max Unavailable',
            value: String(rollingUpdate.maxUnavailable),
            edit: editIntOrPercent(['spec', 'updateStrategy', 'rollingUpdate', 'maxUnavailable'], {
              clearable: true
            })
          });
        } else if (obj.spec !== undefined) {
          propsRows.push(
            unsetRow(
              'Max Unavailable',
              editIntOrPercent(['spec', 'updateStrategy', 'rollingUpdate', 'maxUnavailable'], {
                clearable: true
              })
            )
          );
        }
        if (rollingUpdate && rollingUpdate.maxSurge !== undefined) {
          propsRows.push({
            label: 'Max Surge',
            value: String(rollingUpdate.maxSurge),
            edit: editIntOrPercent(['spec', 'updateStrategy', 'rollingUpdate', 'maxSurge'], {
              clearable: true
            })
          });
        } else if (obj.spec !== undefined) {
          propsRows.push(
            unsetRow(
              'Max Surge',
              editIntOrPercent(['spec', 'updateStrategy', 'rollingUpdate', 'maxSurge'], {
                clearable: true
              })
            )
          );
        }
      }

      propsRows.push(
        {
          label: 'Pods / Scheduling',
          value: schedulingValue
        },
        { label: 'Node Selector', value: nodeSelector, mono: true },
        {
          label: 'Selector',
          value: formatSelector(spec.selector),
          mono: true,
          edit: editLocked(['spec', 'selector'], { type: 'string' }, SELECTOR_LOCKED)
        }
      );

      if (spec.minReadySeconds !== undefined) {
        propsRows.push({
          label: 'Min Ready Seconds',
          value: `${spec.minReadySeconds}s`,
          edit: editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Min Ready Seconds',
            editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.revisionHistoryLimit !== undefined) {
        propsRows.push({
          label: 'Revision History Limit',
          value: String(spec.revisionHistoryLimit),
          edit: editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Revision History Limit',
            editInt(['spec', 'revisionHistoryLimit'], { clearable: true, min: 0 })
          )
        );
      }

      propsRows.push({
        label: 'Status',
        value: isReady ? 'Running' : 'Degraded',
        tone: isReady ? 'ok' : 'warn'
      });

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image', 'Ports'],
            kinds: ['text', 'text', 'text'],
            lines: containers.map(c => [
              typeof c?.name === 'string' && c.name ? c.name : '—',
              typeof c?.image === 'string' && c.image ? c.image : '—',
              Array.isArray(c?.ports)
                ? (c.ports as Array<Record<string, unknown>>)
                    .map(p => `${p.containerPort ?? ''}/${(p.protocol as string) || 'TCP'}`)
                    .join(', ') || '—'
                : '—'
            ])
          }
        });
      }

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: TEMPLATE_SPEC,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      return sections;
    }
  },

  // ── ReplicaSet ───────────────────────────────────────────────────
  {
    group: 'apps',
    kind: 'ReplicaSet',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const desired = typeof spec.replicas === 'number' ? spec.replicas : 0;
      const current = typeof status.replicas === 'number' ? status.replicas : 0;
      const ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
      const isReady = desired > 0 ? ready >= desired : true;

      const ownerRefs = Array.isArray(metadata.ownerReferences)
        ? (metadata.ownerReferences as Array<Record<string, unknown>>)
        : [];
      const owner = ownerRefs[0];

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        }
      ];

      if (owner && typeof owner.kind === 'string' && typeof owner.name === 'string') {
        propsRows.push({
          label: 'Controlled By',
          value: `${owner.kind} ${owner.name}`,
          mono: true,
          link: {
            kind: owner.kind,
            name: owner.name,
            ...(namespace ? { namespace } : {})
          }
        });
      }

      propsRows.push(
        {
          label: 'Replicas',
          value: `Desired: ${desired} | Current: ${current} | Ready: ${ready}`,
          tone: isReady ? 'ok' : 'warn',
          edit: editInt(['spec', 'replicas'], { min: 0 })
        },
        {
          label: 'Selector',
          value: formatSelector(spec.selector),
          mono: true,
          edit: editLocked(['spec', 'selector'], { type: 'string' }, SELECTOR_LOCKED)
        }
      );

      if (spec.minReadySeconds !== undefined) {
        propsRows.push({
          label: 'Min Ready Seconds',
          value: `${spec.minReadySeconds}s`,
          edit: editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Min Ready Seconds',
            editInt(['spec', 'minReadySeconds'], { clearable: true, min: 0 })
          )
        );
      }

      propsRows.push({
        label: 'Status',
        value: isReady ? 'Running' : 'Degraded',
        tone: isReady ? 'ok' : 'warn'
      });

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const templateSpec = getTemplateSpec(obj);
      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image', 'Ports'],
            kinds: ['text', 'text', 'text'],
            lines: containers.map(c => [
              typeof c?.name === 'string' && c.name ? c.name : '—',
              typeof c?.image === 'string' && c.image ? c.image : '—',
              Array.isArray(c?.ports)
                ? (c.ports as Array<Record<string, unknown>>)
                    .map(p => `${p.containerPort ?? ''}/${(p.protocol as string) || 'TCP'}`)
                    .join(', ') || '—'
                : '—'
            ])
          }
        });
      }

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: TEMPLATE_SPEC,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC
          })
        );
      });

      return sections;
    }
  },

  // ── Job ──────────────────────────────────────────────────────────
  {
    group: 'batch',
    kind: 'Job',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const desired = typeof spec.completions === 'number' ? spec.completions : 1;
      const succeeded = typeof status.succeeded === 'number' ? status.succeeded : 0;
      const failed = typeof status.failed === 'number' ? status.failed : 0;
      const active = typeof status.active === 'number' ? status.active : 0;
      const isComplete = succeeded >= desired;

      const ownerRefs = Array.isArray(metadata.ownerReferences)
        ? (metadata.ownerReferences as Array<Record<string, unknown>>)
        : [];
      const owner = ownerRefs[0];

      const duration = formatJobElapsed(status.startTime, status.completionTime);

      const propsRows: OverviewRow[] = [
        {
          label: 'Created',
          value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
          ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
            ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
            : {})
        },
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        }
      ];

      if (owner && typeof owner.kind === 'string' && typeof owner.name === 'string') {
        propsRows.push({
          label: 'Controlled By',
          value: `${owner.kind} ${owner.name}`,
          mono: true,
          link: {
            kind: owner.kind,
            name: owner.name,
            ...(namespace ? { namespace } : {})
          }
        });
      }

      propsRows.push(
        {
          label: 'Completions',
          value: `${succeeded}/${desired} (Failed: ${failed})`,
          edit: editLocked(['spec', 'completions'], { type: 'int', min: 1 }, JOB_TEMPLATE_LOCKED)
        },
        {
          label: 'Parallelism',
          value: String(spec.parallelism ?? 1),
          edit: editInt(['spec', 'parallelism'], { clearable: true, min: 0 })
        },
        {
          label: 'Backoff Limit',
          value: String(spec.backoffLimit ?? 6),
          edit: editLocked(['spec', 'backoffLimit'], { type: 'int', min: 0 }, JOB_TEMPLATE_LOCKED)
        }
      );

      if (spec.activeDeadlineSeconds !== undefined) {
        propsRows.push({
          label: 'Active Deadline Seconds',
          value: `${spec.activeDeadlineSeconds}s`,
          edit: editInt(['spec', 'activeDeadlineSeconds'], { clearable: true, min: 1 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Active Deadline Seconds',
            editInt(['spec', 'activeDeadlineSeconds'], { clearable: true, min: 1 })
          )
        );
      }
      if (spec.ttlSecondsAfterFinished !== undefined) {
        propsRows.push({
          label: 'TTL Seconds After Finished',
          value: `${spec.ttlSecondsAfterFinished}s`,
          edit: editInt(['spec', 'ttlSecondsAfterFinished'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'TTL Seconds After Finished',
            editInt(['spec', 'ttlSecondsAfterFinished'], { clearable: true, min: 0 })
          )
        );
      }
      if (typeof spec.suspend === 'boolean') {
        propsRows.push({
          label: 'Suspend',
          value: String(spec.suspend),
          edit: editBool(['spec', 'suspend'], { clearable: true })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(unsetRow('Suspend', editBool(['spec', 'suspend'], { clearable: true })));
      }
      if (typeof spec.completionMode === 'string' && spec.completionMode) {
        propsRows.push({
          label: 'Completion Mode',
          value: spec.completionMode,
          edit: editLocked(['spec', 'completionMode'], { type: 'string' }, JOB_TEMPLATE_LOCKED)
        });
      }

      if (typeof status.startTime === 'string' && status.startTime) {
        propsRows.push({
          label: 'Start Time',
          value: formatKubeTime(status.startTime, ctx.zone),
          title: kubeTimeTitle(status.startTime, ctx.zone)
        });
      }
      if (typeof status.completionTime === 'string' && status.completionTime) {
        propsRows.push({
          label: 'Completion Time',
          value: formatKubeTime(status.completionTime, ctx.zone),
          title: kubeTimeTitle(status.completionTime, ctx.zone)
        });
      }
      if (duration) {
        propsRows.push({ label: 'Duration', value: duration });
      }

      propsRows.push(
        {
          label: 'Pods Status',
          value: `Succeeded: ${succeeded}, Failed: ${failed}, Active: ${active}`,
          tone: failed > 0 ? 'error' : isComplete ? 'ok' : 'warn'
        },
        {
          label: 'Selector',
          value: formatSelector(spec.selector),
          mono: true,
          edit: editLocked(['spec', 'selector'], { type: 'string' }, JOB_TEMPLATE_LOCKED)
        },
        {
          label: 'Status',
          value: isComplete ? 'Complete' : failed > 0 ? 'Failed' : 'Running',
          tone: isComplete ? 'ok' : failed > 0 ? 'error' : 'warn'
        }
      );

      const sections: OverviewSection[] = [{ rows: propsRows }];

      const templateSpec = getTemplateSpec(obj);
      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (containers.length > 0) {
        sections.push({
          title: 'Containers',
          rows: [],
          table: {
            headers: ['Name', 'Image'],
            kinds: ['text', 'text'],
            lines: containers.map(c => [
              typeof c?.name === 'string' && c.name ? c.name : '—',
              typeof c?.image === 'string' && c.image ? c.image : '—'
            ])
          }
        });
      }

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: TEMPLATE_SPEC,
            lockedReason: JOB_TEMPLATE_LOCKED,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC,
            lockedReason: JOB_TEMPLATE_LOCKED
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: TEMPLATE_SPEC,
            lockedReason: JOB_TEMPLATE_LOCKED
          })
        );
      });

      return sections;
    }
  },

  // ── CronJob ──────────────────────────────────────────────────────
  {
    group: 'batch',
    kind: 'CronJob',
    summarize: (obj, ctx) => {
      const metadata = (obj.metadata as Record<string, unknown> | undefined) || {};
      const spec = (obj.spec as Record<string, unknown> | undefined) || {};
      const status = (obj.status as Record<string, unknown> | undefined) || {};

      const namespace = typeof metadata.namespace === 'string' ? metadata.namespace : '';
      const suspend = typeof spec.suspend === 'boolean' ? spec.suspend : false;
      const rawActive = Array.isArray(status.active)
        ? (status.active as Array<Record<string, unknown>>)
        : [];
      const activeCount = String(rawActive.length);
      const lastScheduleTime =
        typeof status.lastScheduleTime === 'string' && status.lastScheduleTime
          ? status.lastScheduleTime
          : undefined;

      const propsRows: OverviewRow[] = [
        { label: 'Name', value: typeof metadata.name === 'string' ? metadata.name : '' },
        {
          label: 'Namespace',
          value: namespace,
          ...(namespace ? { link: { kind: 'Namespace', name: namespace } } : {})
        },
        {
          label: 'Schedule',
          value: typeof spec.schedule === 'string' && spec.schedule ? spec.schedule : '-',
          mono: true,
          edit: editString(['spec', 'schedule'])
        },
        {
          label: 'Suspend',
          value: String(suspend),
          tone: suspend ? 'warn' : 'ok',
          edit: editBool(['spec', 'suspend'])
        }
      ];

      if (typeof spec.concurrencyPolicy === 'string' && spec.concurrencyPolicy) {
        propsRows.push({
          label: 'Concurrency Policy',
          value: spec.concurrencyPolicy,
          edit: editEnum(['spec', 'concurrencyPolicy'], ['Allow', 'Forbid', 'Replace'], {
            clearable: true
          })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Concurrency Policy',
            editEnum(['spec', 'concurrencyPolicy'], ['Allow', 'Forbid', 'Replace'], {
              clearable: true
            })
          )
        );
      }
      if (spec.startingDeadlineSeconds !== undefined) {
        propsRows.push({
          label: 'Starting Deadline Seconds',
          value: `${spec.startingDeadlineSeconds}s`,
          edit: editInt(['spec', 'startingDeadlineSeconds'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Starting Deadline Seconds',
            editInt(['spec', 'startingDeadlineSeconds'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.successfulJobsHistoryLimit !== undefined) {
        propsRows.push({
          label: 'Successful Jobs History Limit',
          value: String(spec.successfulJobsHistoryLimit),
          edit: editInt(['spec', 'successfulJobsHistoryLimit'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Successful Jobs History Limit',
            editInt(['spec', 'successfulJobsHistoryLimit'], { clearable: true, min: 0 })
          )
        );
      }
      if (spec.failedJobsHistoryLimit !== undefined) {
        propsRows.push({
          label: 'Failed Jobs History Limit',
          value: String(spec.failedJobsHistoryLimit),
          edit: editInt(['spec', 'failedJobsHistoryLimit'], { clearable: true, min: 0 })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow(
            'Failed Jobs History Limit',
            editInt(['spec', 'failedJobsHistoryLimit'], { clearable: true, min: 0 })
          )
        );
      }

      propsRows.push(
        { label: 'Active Jobs', value: activeCount },
        {
          label: 'Last Schedule',
          value: lastScheduleTime ? formatAge(lastScheduleTime, ctx.now) : '-'
        },
        { label: 'Next Execution', value: suspend ? 'N/A' : '-' }
      );

      if (typeof spec.timeZone === 'string' && spec.timeZone) {
        propsRows.push({
          label: 'Time Zone',
          value: spec.timeZone,
          edit: editString(['spec', 'timeZone'], { clearable: true })
        });
      } else if (obj.spec !== undefined) {
        propsRows.push(
          unsetRow('Time Zone', editString(['spec', 'timeZone'], { clearable: true }))
        );
      } else {
        propsRows.push({ label: 'Time Zone', value: '-' });
      }

      propsRows.push({
        label: 'Age',
        value: formatKubeTime(metadata.creationTimestamp, ctx.zone),
        ...(typeof metadata.creationTimestamp === 'string' && metadata.creationTimestamp
          ? { title: kubeTimeTitle(metadata.creationTimestamp, ctx.zone) }
          : {})
      });

      const sections: OverviewSection[] = [{ rows: propsRows }];

      if (rawActive.length > 0) {
        sections.push({
          title: 'Active Jobs',
          rows: [],
          table: {
            headers: ['Name', 'Namespace'],
            kinds: ['link', 'link'],
            lines: rawActive.map(j => {
              const jName = typeof j.name === 'string' ? j.name : '—';
              const jNs = typeof j.namespace === 'string' ? j.namespace : namespace;
              return [jName, jNs];
            }),
            links: rawActive.map(j => {
              const jName = typeof j.name === 'string' ? j.name : '';
              const jNs = typeof j.namespace === 'string' ? j.namespace : namespace;
              return [
                jName
                  ? { kind: 'Job', name: jName, ...(jNs ? { namespace: jNs } : {}) }
                  : undefined,
                jNs ? { kind: 'Namespace', name: jNs } : undefined
              ];
            })
          }
        });
      }

      const templateSpec = getTemplateSpec(obj);
      const containers = Array.isArray(templateSpec?.containers)
        ? (templateSpec!.containers as Array<Record<string, unknown>>)
        : [];
      const initContainers = Array.isArray(templateSpec?.initContainers)
        ? (templateSpec!.initContainers as Array<Record<string, unknown>>)
        : [];
      const templateVolumes = Array.isArray(templateSpec?.volumes)
        ? (templateSpec!.volumes as Array<Record<string, unknown>>)
        : [];

      if (templateSpec) {
        sections.push(
          ...buildPodTemplateSections({
            templateSpec,
            templatePath: CRONJOB_TEMPLATE_SPEC,
            namespace
          })
        );
      }

      initContainers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'init',
            zone: ctx.zone,
            templatePath: CRONJOB_TEMPLATE_SPEC
          })
        );
      });

      containers.forEach(c => {
        sections.push(
          ...buildContainerSections({
            container: c,
            podVolumes: templateVolumes,
            namespace,
            containerType: 'container',
            zone: ctx.zone,
            templatePath: CRONJOB_TEMPLATE_SPEC
          })
        );
      });

      return sections;
    }
  }
];
