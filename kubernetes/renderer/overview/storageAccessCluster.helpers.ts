import type { KubeLinkTarget, KubeObject } from '../columns/types';
import type { OverviewColumnKind, OverviewRow } from './types';
import { formatKubeTime } from '../kubeTime';
import { hasOffset, resolveZone } from '@host/renderer/time';
import { editLocked } from './editHelpers';

const PV_SOURCE_IMMUTABLE = 'cannot be changed after creation';

/** Helpers for storage, access control and cluster overview specs. */

export function safeString(v: unknown, fallback = ''): string {
  if (v === null || v === undefined) return fallback;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return fallback;
}

export function formatAge(ts?: string, now = Date.now()): string {
  if (!ts) return '—';
  const created = new Date(ts).getTime();
  if (isNaN(created)) return '—';
  const diff = now - created;
  if (diff < 0) return '0s';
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

export function formatCreatedDate(ts?: string, zone = resolveZone('system')): string {
  if (!ts) return 'N/A';
  if (!hasOffset(ts)) {
    const d = new Date(ts);
    return isNaN(d.getTime()) ? 'N/A' : d.toLocaleString();
  }
  return formatKubeTime(ts, zone);
}

export function formatCreatedAgeAndDate(ts?: string, now = Date.now(), zone?: string): string {
  if (!ts) return '—';
  return `${formatAge(ts, now)} ago (${formatCreatedDate(ts, zone)})`;
}

export function parseK8sCapacity(value: string | number | undefined | null): number {
  if (value === undefined || value === null || value === '') return 0;
  if (typeof value === 'number') return isNaN(value) ? 0 : value;

  const str = value.toString().trim();
  if (!str) return 0;

  const match = str.match(/^([0-9.]+)\s*([a-zA-Z]*)$/);
  if (!match) return parseFloat(str) || 0;

  const num = parseFloat(match[1]);
  if (isNaN(num)) return 0;
  const unit = match[2];

  const multipliers: Record<string, number> = {
    Ki: 1024,
    KiB: 1024,
    ki: 1024,
    k: 1000,
    Mi: 1024 ** 2,
    MiB: 1024 ** 2,
    mi: 1024 ** 2,
    M: 1000 ** 2,
    Gi: 1024 ** 3,
    GiB: 1024 ** 3,
    gi: 1024 ** 3,
    G: 1000 ** 3,
    Ti: 1024 ** 4,
    TiB: 1024 ** 4,
    ti: 1024 ** 4,
    T: 1000 ** 4,
    Pi: 1024 ** 5,
    PiB: 1024 ** 5,
    pi: 1024 ** 5,
    P: 1000 ** 5,
    Ei: 1024 ** 6,
    EiB: 1024 ** 6,
    ei: 1024 ** 6,
    E: 1000 ** 6,
    m: 0.001,
    u: 0.000001,
    n: 0.000000001
  };

  const multiplier = multipliers[unit] ?? 1;
  return num * multiplier;
}

export function formatCapacity(bytes: number): string {
  if (!bytes || bytes <= 0 || isNaN(bytes)) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const idx = Math.min(Math.max(0, i), sizes.length - 1);
  return `${parseFloat((bytes / Math.pow(k, idx)).toFixed(1))} ${sizes[idx]}`;
}

export function getNodeConditions(conditions?: unknown): string {
  if (!Array.isArray(conditions)) return 'NotReady';
  const ready = conditions.find(
    c => c && typeof c === 'object' && (c as { type?: unknown }).type === 'Ready'
  ) as { type?: string; status?: string; message?: string } | undefined;
  if (!ready) return 'NotReady';
  if (ready.status === 'True') return 'Ready';
  return ready.message || 'NotReady';
}

/** Extracts PV source fields (CSI, HostPath, NFS, Local, iSCSI, FC, RBD, etc.) as rows. */
export function extractPvSourceRows(spec?: KubeObject): OverviewRow[] | null {
  if (!spec) return null;

  const csi = spec.csi as KubeObject | undefined;
  if (csi) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Container Storage Interface',
        edit: editLocked(['spec', 'csi'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (csi.driver) {
      rows.push({ label: 'Driver', value: safeString(csi.driver), mono: true });
    }
    if (csi.volumeHandle) {
      rows.push({ label: 'Volume Handle', value: safeString(csi.volumeHandle), mono: true });
    }
    if (csi.volumeAttributes && typeof csi.volumeAttributes === 'object') {
      for (const [k, v] of Object.entries(csi.volumeAttributes as Record<string, unknown>)) {
        rows.push({ label: k, value: safeString(v) });
      }
    }
    if (csi.fsType) {
      rows.push({ label: 'FS Type', value: safeString(csi.fsType) });
    }
    if (csi.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(csi.readOnly) });
    }
    return rows;
  }

  const hostPath = spec.hostPath as KubeObject | undefined;
  if (hostPath) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'HostPath',
        edit: editLocked(['spec', 'hostPath'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (hostPath.path) {
      rows.push({ label: 'Path', value: safeString(hostPath.path), mono: true });
    }
    if (hostPath.type) {
      rows.push({ label: 'Type', value: safeString(hostPath.type) });
    }
    return rows;
  }

  const nfs = spec.nfs as KubeObject | undefined;
  if (nfs) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'NFS',
        edit: editLocked(['spec', 'nfs'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (nfs.server) {
      rows.push({ label: 'Server', value: safeString(nfs.server), mono: true });
    }
    if (nfs.path) {
      rows.push({ label: 'Path', value: safeString(nfs.path), mono: true });
    }
    if (nfs.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(nfs.readOnly) });
    }
    return rows;
  }

  const local = spec.local as KubeObject | undefined;
  if (local) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Local',
        edit: editLocked(['spec', 'local'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (local.path) {
      rows.push({ label: 'Path', value: safeString(local.path), mono: true });
    }
    if (local.fsType) {
      rows.push({ label: 'FS Type', value: safeString(local.fsType) });
    }
    return rows;
  }

  const iscsi = spec.iscsi as KubeObject | undefined;
  if (iscsi) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'iSCSI',
        edit: editLocked(['spec', 'iscsi'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (iscsi.targetPortal) {
      rows.push({ label: 'Target Portal', value: safeString(iscsi.targetPortal), mono: true });
    }
    if (iscsi.iqn) {
      rows.push({ label: 'IQN', value: safeString(iscsi.iqn), mono: true });
    }
    if (iscsi.lun !== undefined) {
      rows.push({ label: 'LUN', value: String(iscsi.lun) });
    }
    if (iscsi.fsType) {
      rows.push({ label: 'FS Type', value: safeString(iscsi.fsType) });
    }
    if (iscsi.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(iscsi.readOnly) });
    }
    return rows;
  }

  const fc = spec.fc as KubeObject | undefined;
  if (fc) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Fibre Channel',
        edit: editLocked(['spec', 'fc'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (Array.isArray(fc.targetWWNs)) {
      rows.push({ label: 'Target WWNs', value: fc.targetWWNs.join(', ') });
    }
    if (fc.lun !== undefined) {
      rows.push({ label: 'LUN', value: String(fc.lun) });
    }
    if (fc.fsType) {
      rows.push({ label: 'FS Type', value: safeString(fc.fsType) });
    }
    if (fc.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(fc.readOnly) });
    }
    return rows;
  }

  const rbd = spec.rbd as KubeObject | undefined;
  if (rbd) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'RBD',
        edit: editLocked(['spec', 'rbd'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (Array.isArray(rbd.monitors)) {
      rows.push({ label: 'Monitors', value: rbd.monitors.join(', ') });
    }
    if (rbd.image) {
      rows.push({ label: 'Image', value: safeString(rbd.image), mono: true });
    }
    if (rbd.pool) {
      rows.push({ label: 'Pool', value: safeString(rbd.pool) });
    }
    if (rbd.fsType) {
      rows.push({ label: 'FS Type', value: safeString(rbd.fsType) });
    }
    if (rbd.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(rbd.readOnly) });
    }
    return rows;
  }

  const cinder = spec.cinder as KubeObject | undefined;
  if (cinder) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Cinder',
        edit: editLocked(['spec', 'cinder'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (cinder.volumeID) {
      rows.push({ label: 'Volume ID', value: safeString(cinder.volumeID), mono: true });
    }
    if (cinder.fsType) {
      rows.push({ label: 'FS Type', value: safeString(cinder.fsType) });
    }
    if (cinder.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(cinder.readOnly) });
    }
    return rows;
  }

  const awsEbs = spec.awsElasticBlockStore as KubeObject | undefined;
  if (awsEbs) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'AWS EBS',
        edit: editLocked(['spec', 'awsElasticBlockStore'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (awsEbs.volumeID) {
      rows.push({ label: 'Volume ID', value: safeString(awsEbs.volumeID), mono: true });
    }
    if (awsEbs.fsType) {
      rows.push({ label: 'FS Type', value: safeString(awsEbs.fsType) });
    }
    return rows;
  }

  const gcePd = spec.gcePersistentDisk as KubeObject | undefined;
  if (gcePd) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'GCE Persistent Disk',
        edit: editLocked(['spec', 'gcePersistentDisk'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (gcePd.pdName) {
      rows.push({ label: 'PD Name', value: safeString(gcePd.pdName), mono: true });
    }
    if (gcePd.fsType) {
      rows.push({ label: 'FS Type', value: safeString(gcePd.fsType) });
    }
    return rows;
  }

  const azureDisk = spec.azureDisk as KubeObject | undefined;
  if (azureDisk) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Azure Disk',
        edit: editLocked(['spec', 'azureDisk'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (azureDisk.diskName) {
      rows.push({ label: 'Disk Name', value: safeString(azureDisk.diskName), mono: true });
    }
    if (azureDisk.diskURI) {
      rows.push({ label: 'Disk URI', value: safeString(azureDisk.diskURI), mono: true });
    }
    return rows;
  }

  const azureFile = spec.azureFile as KubeObject | undefined;
  if (azureFile) {
    const rows: OverviewRow[] = [
      {
        label: 'Source Provider',
        value: 'Azure File',
        edit: editLocked(['spec', 'azureFile'], { type: 'string' }, PV_SOURCE_IMMUTABLE)
      }
    ];
    if (azureFile.shareName) {
      rows.push({ label: 'Share Name', value: safeString(azureFile.shareName) });
    }
    if (azureFile.secretName) {
      rows.push({ label: 'Secret Name', value: safeString(azureFile.secretName), mono: true });
    }
    if (azureFile.readOnly !== undefined) {
      rows.push({ label: 'Read Only', value: String(azureFile.readOnly) });
    }
    return rows;
  }

  return null;
}

/** Formats Node Capacity & Allocatable lines: [Resource, Capacity, Allocatable]. */
export function formatNodeCapacityAllocatable(
  cap?: Record<string, string>,
  alloc?: Record<string, string>
): string[][] {
  const c = cap || {};
  const a = alloc || {};

  const lines: string[][] = [
    ['CPU', c.cpu || '0', a.cpu || '0'],
    [
      'Memory',
      formatCapacity(parseK8sCapacity(c.memory || '0')),
      formatCapacity(parseK8sCapacity(a.memory || '0'))
    ],
    [
      'Ephemeral Storage',
      formatCapacity(parseK8sCapacity(c['ephemeral-storage'] || '0')),
      formatCapacity(parseK8sCapacity(a['ephemeral-storage'] || '0'))
    ],
    ['Hugepages-1Gi', c['hugepages-1Gi'] || '0', a['hugepages-1Gi'] || '0'],
    ['Hugepages-2Mi', c['hugepages-2Mi'] || '0', a['hugepages-2Mi'] || '0'],
    ['Pods', c.pods || '0', a.pods || '0']
  ];

  // Include any extra resources
  const standardKeys = new Set([
    'cpu',
    'memory',
    'ephemeral-storage',
    'hugepages-1Gi',
    'hugepages-2Mi',
    'pods'
  ]);
  const allKeys = new Set([...Object.keys(c), ...Object.keys(a)]);
  for (const k of allKeys) {
    if (!standardKeys.has(k)) {
      lines.push([k, c[k] || '0', a[k] || '0']);
    }
  }

  return lines;
}

/** Formats Conditions into standard table columns: Type · Status · Reason · Message · Last Heartbeat / Last Transition. */
export function formatConditionsTable(
  conditions?: unknown,
  timestampField: 'lastHeartbeatTime' | 'lastTransitionTime' = 'lastHeartbeatTime',
  zone?: string
): { headers: string[]; kinds: OverviewColumnKind[]; lines: string[][] } | null {
  if (!Array.isArray(conditions) || conditions.length === 0) return null;

  const targetZone = resolveZone(zone ?? 'system');
  const lines: string[][] = [];
  for (const item of conditions) {
    if (!item || typeof item !== 'object') continue;
    const c = item as KubeObject;
    const type = safeString(c.type, '—');
    const status = safeString(c.status, '—');
    const reason = safeString(c.reason, '—');
    const message = safeString(c.message, '—');
    const rawTs =
      timestampField === 'lastHeartbeatTime'
        ? c.lastHeartbeatTime || c.lastTransitionTime
        : c.lastTransitionTime || c.lastHeartbeatTime;
    const ts =
      rawTs && typeof rawTs === 'string' && hasOffset(rawTs)
        ? formatKubeTime(rawTs, targetZone)
        : safeString(rawTs, '—');

    lines.push([type, status, reason, message, ts]);
  }

  if (lines.length === 0) return null;

  return {
    headers: [
      'Type',
      'Status',
      'Reason',
      'Message',
      timestampField === 'lastHeartbeatTime' ? 'Last Heartbeat' : 'Last Transition'
    ],
    kinds: ['text', 'status', 'text', 'text', 'text'],
    lines
  };
}

/** Creates a link target for a named object. */
export function makeKubeLink(
  kind: string,
  name?: string,
  namespace?: string
): KubeLinkTarget | undefined {
  if (!name || name === '—') return undefined;
  return {
    kind,
    name,
    ...(namespace && namespace !== '—' ? { namespace } : {})
  };
}
