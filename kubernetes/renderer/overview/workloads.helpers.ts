import type { KubeLinkTarget, KubeObject } from '../columns/types';
import type { EditPath, OverviewRow, OverviewSection, OverviewTable } from './types';
import { formatKubeTime } from '../kubeTime';
import { hasOffset, resolveZone } from '@host/renderer/time';
import {
  byKey,
  editEnum,
  editInt,
  editLocked,
  editQuantity,
  editString,
  editStringList,
  tableEdit,
  unsetRow
} from './editHelpers';

export interface VolumeInfo {
  type: string;
  source: string;
  link?: KubeLinkTarget;
}

export function formatCreated(timestamp: unknown, now: number, zone?: string): string {
  if (typeof timestamp !== 'string' || !timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  const age = formatAgeString(timestamp, now);
  const createdTime = hasOffset(timestamp)
    ? formatKubeTime(timestamp, zone ?? resolveZone('system'))
    : date.toLocaleString();
  return `${age} ago (${createdTime})`;
}

export function formatAgeString(timestamp: string | undefined | null, now: number): string {
  if (!timestamp) return '-';
  const created = new Date(timestamp).getTime();
  if (Number.isNaN(created)) return '-';
  const diff = Math.max(0, now - created);
  const secs = Math.floor(diff / 1000);
  const mins = Math.floor(secs / 60);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);

  if (days >= 365) {
    const years = Math.floor(days / 365);
    const remDays = days % 365;
    return remDays > 0 ? `${years}y${remDays}d` : `${years}y`;
  }
  if (days > 0) {
    const remHours = hours % 24;
    return remHours > 0 ? `${days}d${remHours}h` : `${days}d`;
  }
  if (hours > 0) {
    const remMins = mins % 60;
    return remMins > 0 ? `${hours}h${remMins}m` : `${hours}h`;
  }
  if (mins > 0) {
    const remSecs = secs % 60;
    return remSecs > 0 ? `${mins}m${remSecs}s` : `${mins}m`;
  }
  return `${Math.max(0, secs)}s`;
}

export function formatJobElapsed(startStr?: unknown, endStr?: unknown): string | undefined {
  if (typeof startStr !== 'string' || typeof endStr !== 'string' || !startStr || !endStr) {
    return undefined;
  }
  const start = new Date(startStr).getTime();
  const end = new Date(endStr).getTime();
  if (Number.isNaN(start) || Number.isNaN(end) || end < start) return undefined;
  const totalSeconds = Math.floor((end - start) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  const hours = Math.floor(minutes / 60);
  const remMinutes = minutes % 60;
  if (hours === 0) return `${minutes}m ${seconds}s`;
  return `${hours}h ${remMinutes}m ${seconds}s`;
}

export function parseVolumeInfo(v: Record<string, unknown>, namespace?: string): VolumeInfo {
  if (v.configMap && typeof v.configMap === 'object') {
    const cm = v.configMap as Record<string, unknown>;
    const name = typeof cm.name === 'string' ? cm.name : '';
    return {
      type: 'ConfigMap',
      source: name || '—',
      link: name ? { kind: 'ConfigMap', name, ...(namespace ? { namespace } : {}) } : undefined
    };
  }
  if (v.secret && typeof v.secret === 'object') {
    const sec = v.secret as Record<string, unknown>;
    const name = typeof sec.secretName === 'string' ? sec.secretName : '';
    return {
      type: 'Secret',
      source: name || '—',
      link: name ? { kind: 'Secret', name, ...(namespace ? { namespace } : {}) } : undefined
    };
  }
  if (v.persistentVolumeClaim && typeof v.persistentVolumeClaim === 'object') {
    const pvc = v.persistentVolumeClaim as Record<string, unknown>;
    const name = typeof pvc.claimName === 'string' ? pvc.claimName : '';
    return {
      type: 'PersistentVolumeClaim',
      source: name || '—',
      link: name
        ? { kind: 'PersistentVolumeClaim', name, ...(namespace ? { namespace } : {}) }
        : undefined
    };
  }
  if (v.emptyDir) {
    return { type: 'EmptyDir', source: '—' };
  }
  if (v.hostPath && typeof v.hostPath === 'object') {
    const hp = v.hostPath as Record<string, unknown>;
    return { type: 'HostPath', source: typeof hp.path === 'string' ? hp.path : '—' };
  }
  if (v.projected) {
    return { type: 'Projected', source: '—' };
  }
  if (v.downwardAPI) {
    return { type: 'DownwardAPI', source: '—' };
  }
  if (v.nfs && typeof v.nfs === 'object') {
    const nfs = v.nfs as Record<string, unknown>;
    const srv = typeof nfs.server === 'string' ? nfs.server : '';
    const path = typeof nfs.path === 'string' ? nfs.path : '';
    return { type: 'NFS', source: srv || path ? `${srv}:${path}` : '—' };
  }
  if (v.csi && typeof v.csi === 'object') {
    const csi = v.csi as Record<string, unknown>;
    return { type: 'CSI', source: typeof csi.driver === 'string' ? csi.driver : '—' };
  }
  return { type: 'Other', source: '—' };
}

export function resolveVolumeLink(
  volName: string,
  volumes: Array<Record<string, unknown>>,
  namespace?: string
): KubeLinkTarget | undefined {
  const vol = volumes.find(v => v.name === volName);
  if (!vol) return undefined;
  return parseVolumeInfo(vol, namespace).link;
}

export function summarizeAffinity(affinity: Record<string, unknown>): OverviewRow[] {
  const rows: OverviewRow[] = [];
  if (affinity.nodeAffinity && typeof affinity.nodeAffinity === 'object') {
    const na = affinity.nodeAffinity as Record<string, unknown>;
    const required = na.requiredDuringSchedulingIgnoredDuringExecution as
      Record<string, unknown> | undefined;
    const preferred = Array.isArray(na.preferredDuringSchedulingIgnoredDuringExecution)
      ? na.preferredDuringSchedulingIgnoredDuringExecution
      : [];
    const parts: string[] = [];
    if (required) parts.push('Required terms');
    if (preferred.length > 0) parts.push(`${preferred.length} preferred terms`);
    rows.push({
      label: 'Node Affinity',
      value: parts.join(', ') || 'Configured'
    });
  }
  if (affinity.podAffinity && typeof affinity.podAffinity === 'object') {
    const pa = affinity.podAffinity as Record<string, unknown>;
    const required = Array.isArray(pa.requiredDuringSchedulingIgnoredDuringExecution)
      ? pa.requiredDuringSchedulingIgnoredDuringExecution
      : [];
    const preferred = Array.isArray(pa.preferredDuringSchedulingIgnoredDuringExecution)
      ? pa.preferredDuringSchedulingIgnoredDuringExecution
      : [];
    const parts: string[] = [];
    if (required.length > 0) parts.push(`${required.length} required rules`);
    if (preferred.length > 0) parts.push(`${preferred.length} preferred rules`);
    rows.push({
      label: 'Pod Affinity',
      value: parts.join(', ') || 'Configured'
    });
  }
  if (affinity.podAntiAffinity && typeof affinity.podAntiAffinity === 'object') {
    const paa = affinity.podAntiAffinity as Record<string, unknown>;
    const required = Array.isArray(paa.requiredDuringSchedulingIgnoredDuringExecution)
      ? paa.requiredDuringSchedulingIgnoredDuringExecution
      : [];
    const preferred = Array.isArray(paa.preferredDuringSchedulingIgnoredDuringExecution)
      ? paa.preferredDuringSchedulingIgnoredDuringExecution
      : [];
    const parts: string[] = [];
    if (required.length > 0) parts.push(`${required.length} required rules`);
    if (preferred.length > 0) parts.push(`${preferred.length} preferred rules`);
    rows.push({
      label: 'Pod Anti-Affinity',
      value: parts.join(', ') || 'Configured'
    });
  }
  return rows;
}

export function getTemplateSpec(obj: KubeObject): Record<string, unknown> | undefined {
  const spec = (obj.spec as Record<string, unknown> | undefined) || {};
  if (spec.template && typeof spec.template === 'object') {
    const t = spec.template as Record<string, unknown>;
    if (t.spec && typeof t.spec === 'object') {
      return t.spec as Record<string, unknown>;
    }
  }
  if (spec.jobTemplate && typeof spec.jobTemplate === 'object') {
    const jt = spec.jobTemplate as Record<string, unknown>;
    if (jt.spec && typeof jt.spec === 'object') {
      const jts = jt.spec as Record<string, unknown>;
      if (jts.template && typeof jts.template === 'object') {
        const jtst = jts.template as Record<string, unknown>;
        if (jtst.spec && typeof jtst.spec === 'object') {
          return jtst.spec as Record<string, unknown>;
        }
      }
    }
  }
  return undefined;
}

export function formatContainerState(
  stateObj?: unknown,
  zone?: string
): {
  text: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
} {
  if (!stateObj || typeof stateObj !== 'object') {
    return { text: 'Unknown', tone: 'neutral' };
  }
  const s = stateObj as Record<string, unknown>;
  if (s.running && typeof s.running === 'object') {
    const r = s.running as Record<string, unknown>;
    const targetZone = resolveZone(zone ?? 'system');
    const started =
      typeof r.startedAt === 'string'
        ? ` (started: ${formatKubeTime(r.startedAt, targetZone)})`
        : '';
    return { text: `Running${started}`, tone: 'ok' };
  }
  if (s.waiting && typeof s.waiting === 'object') {
    const w = s.waiting as Record<string, unknown>;
    const reason = typeof w.reason === 'string' && w.reason ? w.reason : 'Waiting';
    const isErr =
      reason === 'CrashLoopBackOff' ||
      reason === 'ImagePullBackOff' ||
      reason === 'ErrImagePull' ||
      reason === 'CreateContainerConfigError';
    return { text: `Waiting (${reason})`, tone: isErr ? 'error' : 'warn' };
  }
  if (s.terminated && typeof s.terminated === 'object') {
    const t = s.terminated as Record<string, unknown>;
    const code = typeof t.exitCode === 'number' ? t.exitCode : 0;
    const reason = typeof t.reason === 'string' && t.reason ? `, ${t.reason}` : '';
    return {
      text: `Terminated (exit code ${code}${reason})`,
      tone: code === 0 ? 'neutral' : 'error'
    };
  }
  return { text: 'Unknown', tone: 'neutral' };
}

export function formatContainerLastState(
  lastStateObj?: unknown,
  zone?: string
): string | undefined {
  if (!lastStateObj || typeof lastStateObj !== 'object') return undefined;
  const s = lastStateObj as Record<string, unknown>;
  if (s.terminated && typeof s.terminated === 'object') {
    const t = s.terminated as Record<string, unknown>;
    const code = typeof t.exitCode === 'number' ? t.exitCode : 0;
    const reason = typeof t.reason === 'string' && t.reason ? `, ${t.reason}` : '';
    const exitCodeText = `exit code ${code}${reason}`;
    const targetZone = resolveZone(zone ?? 'system');
    const started =
      typeof t.startedAt === 'string'
        ? `, started: ${formatKubeTime(t.startedAt, targetZone)}`
        : '';
    const finished =
      typeof t.finishedAt === 'string'
        ? `, finished: ${formatKubeTime(t.finishedAt, targetZone)}`
        : '';
    return `Terminated (${exitCodeText}${started}${finished})`;
  }
  if (s.waiting && typeof s.waiting === 'object') {
    const w = s.waiting as Record<string, unknown>;
    const reason = typeof w.reason === 'string' && w.reason ? w.reason : 'Waiting';
    return `Waiting (${reason})`;
  }
  return undefined;
}

export function parseProbe(name: string, probe: Record<string, unknown>): string[] {
  let type = '—';
  let target = '—';
  if (probe.httpGet && typeof probe.httpGet === 'object') {
    const hg = probe.httpGet as Record<string, unknown>;
    type = 'HTTP';
    target = `${hg.path || '/'} on port ${hg.port ?? ''}`;
  } else if (probe.tcpSocket && typeof probe.tcpSocket === 'object') {
    const tcp = probe.tcpSocket as Record<string, unknown>;
    type = 'TCP';
    target = `Port ${tcp.port ?? ''}`;
  } else if (probe.exec && typeof probe.exec === 'object') {
    const ex = probe.exec as Record<string, unknown>;
    type = 'Exec';
    target = Array.isArray(ex.command) ? ex.command.map(String).join(' ') : '—';
  } else if (probe.grpc && typeof probe.grpc === 'object') {
    const gr = probe.grpc as Record<string, unknown>;
    type = 'gRPC';
    target = `Port ${gr.port ?? ''}`;
  }

  const initialDelay =
    probe.initialDelaySeconds !== undefined ? `${probe.initialDelaySeconds}s` : '0s';
  const period = probe.periodSeconds !== undefined ? `${probe.periodSeconds}s` : '10s';
  const timeout = probe.timeoutSeconds !== undefined ? `${probe.timeoutSeconds}s` : '1s';
  const successThreshold =
    probe.successThreshold !== undefined ? String(probe.successThreshold) : '1';
  const failureThreshold =
    probe.failureThreshold !== undefined ? String(probe.failureThreshold) : '3';

  return [name, type, target, initialDelay, period, timeout, successThreshold, failureThreshold];
}

export interface ContainerSectionOptions {
  container: Record<string, unknown>;
  containerStatus?: Record<string, unknown>;
  podVolumes?: Array<Record<string, unknown>>;
  namespace?: string;
  containerType?: 'container' | 'init' | 'ephemeral';
  zone?: string;
  templatePath?: EditPath;
  lockedReason?: string;
}

export function buildContainerSections(options: ContainerSectionOptions): OverviewSection[] {
  const {
    container: c,
    containerStatus: st,
    podVolumes = [],
    namespace,
    containerType,
    zone,
    templatePath,
    lockedReason
  } = options;
  const name = typeof c.name === 'string' && c.name ? c.name : '—';
  const prefix =
    containerType === 'init'
      ? 'Init container'
      : containerType === 'ephemeral'
        ? 'Ephemeral container'
        : 'Container';
  const group = `${prefix} ${name}`;

  const listKey =
    containerType === 'init'
      ? 'initContainers'
      : containerType === 'ephemeral'
        ? 'ephemeralContainers'
        : 'containers';
  const cName = typeof c.name === 'string' && c.name ? c.name : '';
  const containerPath: EditPath = templatePath
    ? [...templatePath, listKey, byKey('name', cName)]
    : [];
  const isPod =
    lockedReason === "A pod's spec cannot be changed after it is created; edit its owner.";

  const sections: OverviewSection[] = [];

  // 1. Properties
  const propRows: OverviewRow[] = [];
  if (typeof c.image === 'string' && c.image) {
    propRows.push({
      label: 'Image',
      value: c.image,
      mono: true,
      ...(templatePath
        ? {
            edit:
              lockedReason && !isPod
                ? editLocked([...containerPath, 'image'], { type: 'string' }, lockedReason)
                : editString([...containerPath, 'image'])
          }
        : {})
    });
  }
  if (typeof c.imagePullPolicy === 'string' && c.imagePullPolicy) {
    propRows.push({
      label: 'Image Pull Policy',
      value: c.imagePullPolicy,
      ...(templatePath
        ? {
            edit: lockedReason
              ? editLocked(
                  [...containerPath, 'imagePullPolicy'],
                  { type: 'enum', options: ['Always', 'IfNotPresent', 'Never'] },
                  lockedReason
                )
              : editEnum(
                  [...containerPath, 'imagePullPolicy'],
                  ['Always', 'IfNotPresent', 'Never'],
                  { clearable: true }
                )
          }
        : {})
    });
  } else if (templatePath && !lockedReason) {
    propRows.push(
      unsetRow(
        'Image Pull Policy',
        editEnum([...containerPath, 'imagePullPolicy'], ['Always', 'IfNotPresent', 'Never'], {
          clearable: true
        })
      )
    );
  }
  if (st) {
    const state = formatContainerState(st.state, zone);
    propRows.push({ label: 'State', value: state.text, tone: state.tone });

    const lastState = formatContainerLastState(st.lastState, zone);
    if (lastState) {
      propRows.push({ label: 'Last State', value: lastState });
    }

    const ready = st.ready === true;
    propRows.push({
      label: 'Ready',
      value: ready ? 'True' : 'False',
      tone: ready ? 'ok' : 'warn'
    });

    const restarts = typeof st.restartCount === 'number' ? st.restartCount : 0;
    propRows.push({ label: 'Restart Count', value: String(restarts) });

    if (st.started !== undefined) {
      propRows.push({ label: 'Started', value: st.started ? 'True' : 'False' });
    }
  }

  if (propRows.length > 0) {
    sections.push({
      group,
      rows: propRows
    });
  }

  // 2. Ports
  const ports = Array.isArray(c.ports) ? (c.ports as Array<Record<string, unknown>>) : [];
  if (ports.length > 0) {
    const table: OverviewTable = {
      headers: ['Name', 'Container Port', 'Protocol', 'Host Port'],
      kinds: ['text', 'number', 'text', 'number'],
      lines: ports.map(p => [
        typeof p.name === 'string' && p.name ? p.name : '—',
        p.containerPort !== undefined ? String(p.containerPort) : '—',
        typeof p.protocol === 'string' && p.protocol ? p.protocol : 'TCP',
        p.hostPort !== undefined ? String(p.hostPort) : '—'
      ]),
      ...(templatePath && !lockedReason
        ? {
            edit: tableEdit({
              path: [...containerPath, 'ports'],
              columns: [
                undefined,
                { field: ['containerPort'], control: { type: 'int', min: 1, max: 65535 } },
                undefined,
                undefined
              ],
              addable: true,
              removable: true
            })
          }
        : {})
    };
    sections.push({
      group,
      title: 'Ports',
      rows: [],
      table
    });
  }

  // 3. Environment
  const envVars = Array.isArray(c.env) ? (c.env as Array<Record<string, unknown>>) : [];
  if (envVars.length > 0) {
    const lines: string[][] = [];
    const links: Array<Array<KubeLinkTarget | undefined>> = [];

    envVars.forEach(e => {
      const eName = typeof e.name === 'string' ? e.name : '—';
      let value = typeof e.value === 'string' ? e.value : '—';
      let source = 'Value';
      let link: KubeLinkTarget | undefined;

      if (e.valueFrom && typeof e.valueFrom === 'object') {
        const vf = e.valueFrom as Record<string, unknown>;
        if (vf.configMapKeyRef && typeof vf.configMapKeyRef === 'object') {
          const cm = vf.configMapKeyRef as Record<string, unknown>;
          const cmName = typeof cm.name === 'string' ? cm.name : '';
          const cmKey = typeof cm.key === 'string' ? cm.key : '';
          source = `ConfigMap ${cmName}/${cmKey}`;
          value = '—';
          if (cmName) {
            link = { kind: 'ConfigMap', name: cmName, ...(namespace ? { namespace } : {}) };
          }
        } else if (vf.secretKeyRef && typeof vf.secretKeyRef === 'object') {
          const sec = vf.secretKeyRef as Record<string, unknown>;
          const secName = typeof sec.name === 'string' ? sec.name : '';
          const secKey = typeof sec.key === 'string' ? sec.key : '';
          source = `Secret ${secName}/${secKey}`;
          value = '—';
          if (secName) {
            link = { kind: 'Secret', name: secName, ...(namespace ? { namespace } : {}) };
          }
        } else if (vf.fieldRef && typeof vf.fieldRef === 'object') {
          const fr = vf.fieldRef as Record<string, unknown>;
          source = `Field ${fr.fieldPath ?? ''}`;
          value = '—';
        } else if (vf.resourceFieldRef && typeof vf.resourceFieldRef === 'object') {
          const rfr = vf.resourceFieldRef as Record<string, unknown>;
          source = `Resource ${rfr.resource ?? ''}`;
          value = '—';
        }
      }

      lines.push([eName, value, source]);
      links.push([undefined, undefined, link]);
    });

    const table: OverviewTable = {
      headers: ['Name', 'Value', 'Source'],
      kinds: ['text', 'text', 'link'],
      lines,
      links,
      ...(templatePath && !lockedReason
        ? {
            edit: tableEdit({
              path: [...containerPath, 'env'],
              key: 'name',
              // The Name is editable too: a table edit writes the whole list, so a rename moves no address.
              columns: [
                { field: ['name'], control: { type: 'string' } },
                { field: ['value'], control: { type: 'string' } },
                undefined
              ],
              addable: true,
              removable: true,
              lockedWhenItemHas: ['valueFrom']
            })
          }
        : {})
    };

    sections.push({
      group,
      title: 'Environment',
      rows: [],
      table,
      collapsed: lines.length > 8
    });
  }

  // 4. Environment from
  const envFrom = Array.isArray(c.envFrom) ? (c.envFrom as Array<Record<string, unknown>>) : [];
  if (envFrom.length > 0) {
    const lines: string[][] = [];
    const links: Array<Array<KubeLinkTarget | undefined>> = [];

    envFrom.forEach(ef => {
      let type = '—';
      let refName = '—';
      const prefixStr = typeof ef.prefix === 'string' && ef.prefix ? ef.prefix : '—';
      let optionalStr = 'false';
      let link: KubeLinkTarget | undefined;

      if (ef.configMapRef && typeof ef.configMapRef === 'object') {
        const cm = ef.configMapRef as Record<string, unknown>;
        type = 'ConfigMap';
        refName = typeof cm.name === 'string' ? cm.name : '—';
        optionalStr = cm.optional ? 'true' : 'false';
        if (typeof cm.name === 'string' && cm.name) {
          link = { kind: 'ConfigMap', name: cm.name, ...(namespace ? { namespace } : {}) };
        }
      } else if (ef.secretRef && typeof ef.secretRef === 'object') {
        const sec = ef.secretRef as Record<string, unknown>;
        type = 'Secret';
        refName = typeof sec.name === 'string' ? sec.name : '—';
        optionalStr = sec.optional ? 'true' : 'false';
        if (typeof sec.name === 'string' && sec.name) {
          link = { kind: 'Secret', name: sec.name, ...(namespace ? { namespace } : {}) };
        }
      }

      lines.push([type, refName, prefixStr, optionalStr]);
      links.push([undefined, link, undefined, undefined]);
    });

    const table: OverviewTable = {
      headers: ['Type', 'Name', 'Prefix', 'Optional'],
      kinds: ['text', 'link', 'text', 'text'],
      lines,
      links
    };

    sections.push({
      group,
      title: 'Environment From',
      rows: [],
      table
    });
  }

  // 5. Resources
  const res = (c.resources as Record<string, unknown> | undefined) || {};
  const req = (res.requests as Record<string, string> | undefined) || {};
  const lim = (res.limits as Record<string, string> | undefined) || {};
  const hasCpu = req.cpu || lim.cpu;
  const hasMem = req.memory || lim.memory;
  const hasStorage = req['ephemeral-storage'] || lim['ephemeral-storage'];

  if (templatePath) {
    const resRows: OverviewRow[] = [];
    if (req.cpu) {
      resRows.push({
        label: 'CPU Request',
        value: req.cpu,
        edit: lockedReason
          ? editLocked(
              [...containerPath, 'resources', 'requests', 'cpu'],
              { type: 'quantity' },
              lockedReason
            )
          : editQuantity([...containerPath, 'resources', 'requests', 'cpu'], { clearable: true })
      });
    } else if (!lockedReason) {
      resRows.push(
        unsetRow(
          'CPU Request',
          editQuantity([...containerPath, 'resources', 'requests', 'cpu'], { clearable: true })
        )
      );
    }

    if (lim.cpu) {
      resRows.push({
        label: 'CPU Limit',
        value: lim.cpu,
        edit: lockedReason
          ? editLocked(
              [...containerPath, 'resources', 'limits', 'cpu'],
              { type: 'quantity' },
              lockedReason
            )
          : editQuantity([...containerPath, 'resources', 'limits', 'cpu'], { clearable: true })
      });
    } else if (!lockedReason) {
      resRows.push(
        unsetRow(
          'CPU Limit',
          editQuantity([...containerPath, 'resources', 'limits', 'cpu'], { clearable: true })
        )
      );
    }

    if (req.memory) {
      resRows.push({
        label: 'Memory Request',
        value: req.memory,
        edit: lockedReason
          ? editLocked(
              [...containerPath, 'resources', 'requests', 'memory'],
              { type: 'quantity' },
              lockedReason
            )
          : editQuantity([...containerPath, 'resources', 'requests', 'memory'], { clearable: true })
      });
    } else if (!lockedReason) {
      resRows.push(
        unsetRow(
          'Memory Request',
          editQuantity([...containerPath, 'resources', 'requests', 'memory'], { clearable: true })
        )
      );
    }

    if (lim.memory) {
      resRows.push({
        label: 'Memory Limit',
        value: lim.memory,
        edit: lockedReason
          ? editLocked(
              [...containerPath, 'resources', 'limits', 'memory'],
              { type: 'quantity' },
              lockedReason
            )
          : editQuantity([...containerPath, 'resources', 'limits', 'memory'], { clearable: true })
      });
    } else if (!lockedReason) {
      resRows.push(
        unsetRow(
          'Memory Limit',
          editQuantity([...containerPath, 'resources', 'limits', 'memory'], { clearable: true })
        )
      );
    }

    if (req['ephemeral-storage']) {
      resRows.push({ label: 'Ephemeral Storage Request', value: req['ephemeral-storage'] });
    }
    if (lim['ephemeral-storage']) {
      resRows.push({ label: 'Ephemeral Storage Limit', value: lim['ephemeral-storage'] });
    }

    if (resRows.length > 0) {
      sections.push({
        group,
        title: 'Resources',
        rows: resRows
      });
    }
  } else if (hasCpu || hasMem || hasStorage) {
    const lines: string[][] = [];
    if (hasCpu) {
      lines.push(['CPU', req.cpu || '—', lim.cpu || '—']);
    }
    if (hasMem) {
      lines.push(['Memory', req.memory || '—', lim.memory || '—']);
    }
    if (hasStorage) {
      lines.push([
        'Ephemeral Storage',
        req['ephemeral-storage'] || '—',
        lim['ephemeral-storage'] || '—'
      ]);
    }
    sections.push({
      group,
      title: 'Resources',
      rows: [],
      table: {
        headers: ['Resource', 'Request', 'Limit'],
        kinds: ['text', 'text', 'text'],
        lines
      }
    });
  }

  // 6. Probes
  if (templatePath) {
    const probeRows: OverviewRow[] = [];
    const probeConfigs = [
      { key: 'livenessProbe', name: 'Liveness' },
      { key: 'readinessProbe', name: 'Readiness' },
      { key: 'startupProbe', name: 'Startup' }
    ] as const;

    for (const { key, name: pName } of probeConfigs) {
      const probeObj = c[key];
      if (probeObj && typeof probeObj === 'object') {
        const p = probeObj as Record<string, unknown>;
        if (p.httpGet && typeof p.httpGet === 'object') {
          const hg = p.httpGet as Record<string, unknown>;
          if (typeof hg.path === 'string' && hg.path) {
            probeRows.push({
              label: `${pName} HTTP Path`,
              value: hg.path,
              edit: lockedReason
                ? editLocked(
                    [...containerPath, key, 'httpGet', 'path'],
                    { type: 'string' },
                    lockedReason
                  )
                : editString([...containerPath, key, 'httpGet', 'path'])
            });
          } else if (!lockedReason) {
            probeRows.push(
              unsetRow(`${pName} HTTP Path`, editString([...containerPath, key, 'httpGet', 'path']))
            );
          }
        }
        if (p.initialDelaySeconds !== undefined) {
          probeRows.push({
            label: `${pName} Initial Delay`,
            value: `${p.initialDelaySeconds}s`,
            edit: lockedReason
              ? editLocked(
                  [...containerPath, key, 'initialDelaySeconds'],
                  { type: 'int', min: 0 },
                  lockedReason
                )
              : editInt([...containerPath, key, 'initialDelaySeconds'], {
                  clearable: true,
                  min: 0
                })
          });
        } else if (!lockedReason) {
          probeRows.push(
            unsetRow(
              `${pName} Initial Delay`,
              editInt([...containerPath, key, 'initialDelaySeconds'], {
                clearable: true,
                min: 0
              })
            )
          );
        }
        if (p.periodSeconds !== undefined) {
          probeRows.push({
            label: `${pName} Period`,
            value: `${p.periodSeconds}s`,
            edit: lockedReason
              ? editLocked(
                  [...containerPath, key, 'periodSeconds'],
                  { type: 'int', min: 1 },
                  lockedReason
                )
              : editInt([...containerPath, key, 'periodSeconds'], { clearable: true, min: 1 })
          });
        } else if (!lockedReason) {
          probeRows.push(
            unsetRow(
              `${pName} Period`,
              editInt([...containerPath, key, 'periodSeconds'], { clearable: true, min: 1 })
            )
          );
        }
        if (p.timeoutSeconds !== undefined) {
          probeRows.push({
            label: `${pName} Timeout`,
            value: `${p.timeoutSeconds}s`,
            edit: lockedReason
              ? editLocked(
                  [...containerPath, key, 'timeoutSeconds'],
                  { type: 'int', min: 1 },
                  lockedReason
                )
              : editInt([...containerPath, key, 'timeoutSeconds'], { clearable: true, min: 1 })
          });
        } else if (!lockedReason) {
          probeRows.push(
            unsetRow(
              `${pName} Timeout`,
              editInt([...containerPath, key, 'timeoutSeconds'], { clearable: true, min: 1 })
            )
          );
        }
        if (p.successThreshold !== undefined) {
          probeRows.push({
            label: `${pName} Success Threshold`,
            value: String(p.successThreshold),
            edit: lockedReason
              ? editLocked(
                  [...containerPath, key, 'successThreshold'],
                  { type: 'int', min: 1 },
                  lockedReason
                )
              : editInt([...containerPath, key, 'successThreshold'], { clearable: true, min: 1 })
          });
        } else if (!lockedReason) {
          probeRows.push(
            unsetRow(
              `${pName} Success Threshold`,
              editInt([...containerPath, key, 'successThreshold'], { clearable: true, min: 1 })
            )
          );
        }
        if (p.failureThreshold !== undefined) {
          probeRows.push({
            label: `${pName} Failure Threshold`,
            value: String(p.failureThreshold),
            edit: lockedReason
              ? editLocked(
                  [...containerPath, key, 'failureThreshold'],
                  { type: 'int', min: 1 },
                  lockedReason
                )
              : editInt([...containerPath, key, 'failureThreshold'], { clearable: true, min: 1 })
          });
        } else if (!lockedReason) {
          probeRows.push(
            unsetRow(
              `${pName} Failure Threshold`,
              editInt([...containerPath, key, 'failureThreshold'], { clearable: true, min: 1 })
            )
          );
        }
      }
    }

    if (probeRows.length > 0) {
      sections.push({
        group,
        title: 'Probes',
        rows: probeRows
      });
    }
  } else {
    const probeLines: string[][] = [];
    if (c.livenessProbe && typeof c.livenessProbe === 'object') {
      probeLines.push(parseProbe('Liveness', c.livenessProbe as Record<string, unknown>));
    }
    if (c.readinessProbe && typeof c.readinessProbe === 'object') {
      probeLines.push(parseProbe('Readiness', c.readinessProbe as Record<string, unknown>));
    }
    if (c.startupProbe && typeof c.startupProbe === 'object') {
      probeLines.push(parseProbe('Startup', c.startupProbe as Record<string, unknown>));
    }

    if (probeLines.length > 0) {
      const table: OverviewTable = {
        headers: [
          'Probe',
          'Type',
          'Target',
          'Initial Delay',
          'Period',
          'Timeout',
          'Success Threshold',
          'Failure Threshold'
        ],
        kinds: ['text', 'text', 'text', 'number', 'number', 'number', 'number', 'number'],
        lines: probeLines
      };
      sections.push({
        group,
        title: 'Probes',
        rows: [],
        table
      });
    }
  }

  // 7. Volume Mounts
  const mounts = Array.isArray(c.volumeMounts)
    ? (c.volumeMounts as Array<Record<string, unknown>>)
    : [];
  if (mounts.length > 0) {
    const lines: string[][] = [];
    const links: Array<Array<KubeLinkTarget | undefined>> = [];

    mounts.forEach(m => {
      const mName = typeof m.name === 'string' ? m.name : '—';
      const mPath = typeof m.mountPath === 'string' ? m.mountPath : '—';
      const sPath = typeof m.subPath === 'string' && m.subPath ? m.subPath : '—';
      const ro = m.readOnly ? 'true' : 'false';
      const link =
        typeof m.name === 'string' ? resolveVolumeLink(m.name, podVolumes, namespace) : undefined;

      lines.push([mName, mPath, sPath, ro]);
      links.push([link, undefined, undefined, undefined]);
    });

    const table: OverviewTable = {
      headers: ['Name', 'Mount Path', 'Sub Path', 'Read Only'],
      kinds: ['link', 'text', 'text', 'text'],
      lines,
      links
    };
    sections.push({
      group,
      title: 'Volume Mounts',
      rows: [],
      table
    });
  }

  // 8. Security Context
  if (c.securityContext && typeof c.securityContext === 'object') {
    const sc = c.securityContext as Record<string, unknown>;
    const scRows: OverviewRow[] = [];
    if (sc.privileged !== undefined) {
      scRows.push({ label: 'Privileged', value: String(sc.privileged) });
    }
    if (sc.runAsUser !== undefined) {
      scRows.push({ label: 'Run As User', value: String(sc.runAsUser) });
    }
    if (sc.runAsGroup !== undefined) {
      scRows.push({ label: 'Run As Group', value: String(sc.runAsGroup) });
    }
    if (sc.runAsNonRoot !== undefined) {
      scRows.push({ label: 'Run As Non-Root', value: String(sc.runAsNonRoot) });
    }
    if (sc.readOnlyRootFilesystem !== undefined) {
      scRows.push({
        label: 'Read-Only Root Filesystem',
        value: String(sc.readOnlyRootFilesystem)
      });
    }
    if (sc.allowPrivilegeEscalation !== undefined) {
      scRows.push({
        label: 'Allow Privilege Escalation',
        value: String(sc.allowPrivilegeEscalation)
      });
    }
    if (sc.capabilities && typeof sc.capabilities === 'object') {
      const caps = sc.capabilities as Record<string, unknown>;
      if (Array.isArray(caps.add) && caps.add.length > 0) {
        scRows.push({ label: 'Capabilities Add', value: caps.add.map(String).join(', ') });
      }
      if (Array.isArray(caps.drop) && caps.drop.length > 0) {
        scRows.push({ label: 'Capabilities Drop', value: caps.drop.map(String).join(', ') });
      }
    }
    if (sc.seccompProfile && typeof sc.seccompProfile === 'object') {
      const sp = sc.seccompProfile as Record<string, unknown>;
      const spType = typeof sp.type === 'string' ? sp.type : '';
      const local =
        typeof sp.localhostProfile === 'string' && sp.localhostProfile
          ? ` (${sp.localhostProfile})`
          : '';
      if (spType) {
        scRows.push({ label: 'Seccomp Profile', value: `${spType}${local}` });
      }
    }

    if (scRows.length > 0) {
      sections.push({
        group,
        title: 'Security Context',
        rows: scRows
      });
    }
  }

  // 9. Command & Args
  const cmdRows: OverviewRow[] = [];
  const hasCommand =
    (Array.isArray(c.command) && c.command.length > 0) ||
    (typeof c.command === 'string' && c.command);
  const hasArgs =
    (Array.isArray(c.args) && c.args.length > 0) || (typeof c.args === 'string' && c.args);

  if (hasCommand) {
    const cmdVal = Array.isArray(c.command) ? c.command.map(String).join(' ') : String(c.command);
    cmdRows.push({
      label: 'Command',
      value: cmdVal,
      mono: true,
      ...(templatePath
        ? {
            edit: lockedReason
              ? editLocked([...containerPath, 'command'], { type: 'stringList' }, lockedReason)
              : editStringList([...containerPath, 'command'], { clearable: true })
          }
        : {})
    });
  } else if (templatePath && !lockedReason) {
    cmdRows.push(
      unsetRow('Command', editStringList([...containerPath, 'command'], { clearable: true }), true)
    );
  }

  if (hasArgs) {
    const argsVal = Array.isArray(c.args) ? c.args.map(String).join(' ') : String(c.args);
    cmdRows.push({
      label: 'Args',
      value: argsVal,
      mono: true,
      ...(templatePath
        ? {
            edit: lockedReason
              ? editLocked([...containerPath, 'args'], { type: 'stringList' }, lockedReason)
              : editStringList([...containerPath, 'args'], { clearable: true })
          }
        : {})
    });
  } else if (templatePath && !lockedReason) {
    cmdRows.push(
      unsetRow('Args', editStringList([...containerPath, 'args'], { clearable: true }), true)
    );
  }

  if (cmdRows.length > 0) {
    sections.push({
      group,
      title: 'Command & Arguments',
      rows: cmdRows
    });
  }

  return sections;
}

export interface PodTemplateSectionOptions {
  templateSpec?: Record<string, unknown>;
  templatePath: EditPath;
  lockedReason?: string;
  namespace?: string;
}

export function buildPodTemplateSections(options: PodTemplateSectionOptions): OverviewSection[] {
  const { templateSpec, templatePath, lockedReason, namespace } = options;
  if (!templateSpec) return [];

  const sections: OverviewSection[] = [];

  // 1. Pod Template section
  const rows: OverviewRow[] = [];

  // Service Account
  if (typeof templateSpec.serviceAccountName === 'string' && templateSpec.serviceAccountName) {
    rows.push({
      label: 'Service Account',
      value: templateSpec.serviceAccountName,
      mono: true,
      link: {
        kind: 'ServiceAccount',
        name: templateSpec.serviceAccountName,
        ...(namespace ? { namespace } : {})
      },
      edit: lockedReason
        ? editLocked([...templatePath, 'serviceAccountName'], { type: 'string' }, lockedReason)
        : editString([...templatePath, 'serviceAccountName'], { clearable: true })
    });
  } else {
    rows.push(
      unsetRow(
        'Service Account',
        lockedReason
          ? editLocked([...templatePath, 'serviceAccountName'], { type: 'string' }, lockedReason)
          : editString([...templatePath, 'serviceAccountName'], { clearable: true })
      )
    );
  }

  // Termination Grace Period
  if (templateSpec.terminationGracePeriodSeconds !== undefined) {
    rows.push({
      label: 'Termination Grace Period',
      value: `${templateSpec.terminationGracePeriodSeconds}s`,
      edit: lockedReason
        ? editLocked(
            [...templatePath, 'terminationGracePeriodSeconds'],
            { type: 'int', min: 0 },
            lockedReason
          )
        : editInt([...templatePath, 'terminationGracePeriodSeconds'], {
            clearable: true,
            min: 0
          })
    });
  } else {
    rows.push(
      unsetRow(
        'Termination Grace Period',
        lockedReason
          ? editLocked(
              [...templatePath, 'terminationGracePeriodSeconds'],
              { type: 'int', min: 0 },
              lockedReason
            )
          : editInt([...templatePath, 'terminationGracePeriodSeconds'], {
              clearable: true,
              min: 0
            })
      )
    );
  }

  // Priority Class
  if (typeof templateSpec.priorityClassName === 'string' && templateSpec.priorityClassName) {
    rows.push({
      label: 'Priority Class',
      value: templateSpec.priorityClassName,
      mono: true,
      link: { kind: 'PriorityClass', name: templateSpec.priorityClassName },
      edit: lockedReason
        ? editLocked([...templatePath, 'priorityClassName'], { type: 'string' }, lockedReason)
        : editString([...templatePath, 'priorityClassName'], { clearable: true })
    });
  } else {
    rows.push(
      unsetRow(
        'Priority Class',
        lockedReason
          ? editLocked([...templatePath, 'priorityClassName'], { type: 'string' }, lockedReason)
          : editString([...templatePath, 'priorityClassName'], { clearable: true })
      )
    );
  }

  sections.push({
    title: 'Pod Template',
    rows
  });

  // 2. Node Selector section
  const nodeSelectorObj =
    templateSpec.nodeSelector && typeof templateSpec.nodeSelector === 'object'
      ? (templateSpec.nodeSelector as Record<string, unknown>)
      : undefined;
  const selEntries = nodeSelectorObj ? Object.entries(nodeSelectorObj) : [];

  if (!lockedReason) {
    // When absent emit an empty Node Selector section with mapEdit so the first label can be added
    sections.push({
      title: 'Node Selector',
      rows: selEntries.map(([k, v]) => ({
        label: k,
        value: String(v),
        mono: true
      })),
      mapEdit: { path: [...templatePath, 'nodeSelector'], label: 'Node Selector' }
    });
  } else if (selEntries.length > 0) {
    sections.push({
      title: 'Node Selector',
      rows: selEntries.map(([k, v]) => ({
        label: k,
        value: String(v),
        mono: true
      }))
    });
  }

  // 3. Tolerations section
  const tolerations = Array.isArray(templateSpec.tolerations)
    ? (templateSpec.tolerations as Array<Record<string, unknown>>)
    : [];
  if (!lockedReason || tolerations.length > 0) {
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
        ...(lockedReason
          ? {}
          : {
              edit: tableEdit({
                path: [...templatePath, 'tolerations'],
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
              })
            })
      }
    });
  }

  return sections;
}
