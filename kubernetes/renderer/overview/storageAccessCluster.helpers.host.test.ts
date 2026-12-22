import { describe, expect, it } from 'vitest';
import {
  extractPvSourceRows,
  formatAge,
  formatCapacity,
  formatConditionsTable,
  formatCreatedAgeAndDate,
  formatCreatedDate,
  formatNodeCapacityAllocatable,
  getNodeConditions,
  makeKubeLink,
  parseK8sCapacity,
  safeString
} from './storageAccessCluster.helpers';

describe('storageAccessCluster.helpers', () => {
  describe('safeString', () => {
    it('handles null, undefined, strings, numbers, booleans', () => {
      expect(safeString(null, 'default')).toBe('default');
      expect(safeString(undefined, '—')).toBe('—');
      expect(safeString('hello')).toBe('hello');
      expect(safeString(42)).toBe('42');
      expect(safeString(true)).toBe('true');
      expect(safeString({}, 'obj-fallback')).toBe('obj-fallback');
    });
  });

  describe('formatAge & formatCreatedDate & formatCreatedAgeAndDate', () => {
    const now = new Date('2026-11-01T12:00:00Z').getTime();

    it('formats ages across ranges', () => {
      expect(formatAge(undefined, now)).toBe('—');
      expect(formatAge('invalid-date', now)).toBe('—');
      expect(formatAge('2026-11-01T12:00:05Z', now)).toBe('0s');
      expect(formatAge('2026-11-01T11:59:30Z', now)).toBe('30s');
      expect(formatAge('2026-11-01T11:45:00Z', now)).toBe('15m');
      expect(formatAge('2026-11-01T11:45:10Z', now)).toBe('14m50s');
      expect(formatAge('2026-11-01T08:00:00Z', now)).toBe('4h');
      expect(formatAge('2026-11-01T08:15:00Z', now)).toBe('3h45m');
      expect(formatAge('2026-10-30T12:00:00Z', now)).toBe('2d');
      expect(formatAge('2026-10-30T06:00:00Z', now)).toBe('2d6h');
      expect(formatAge('2024-11-01T12:00:00Z', now)).toBe('2y');
    });

    it('formats created date and combined string', () => {
      expect(formatCreatedDate(undefined)).toBe('N/A');
      expect(formatCreatedDate('invalid')).toBe('N/A');
      expect(formatCreatedAgeAndDate(undefined)).toBe('—');
      const formatted = formatCreatedAgeAndDate('2026-10-30T12:00:00Z', now);
      expect(formatted).toMatch(/^2d ago \(/);
    });
  });

  describe('parseK8sCapacity & formatCapacity', () => {
    it('parses k8s byte suffixes and multipliers', () => {
      expect(parseK8sCapacity('1024Ki')).toBe(1024 * 1024);
      expect(parseK8sCapacity('10Mi')).toBe(10 * 1024 * 1024);
      expect(parseK8sCapacity('2Gi')).toBe(2 * 1024 * 1024 * 1024);
      expect(parseK8sCapacity('1Ti')).toBe(1024 ** 4);
      expect(parseK8sCapacity('500M')).toBe(500 * 1000 * 1000);
      expect(parseK8sCapacity('100')).toBe(100);
      expect(parseK8sCapacity(200)).toBe(200);
      expect(parseK8sCapacity('')).toBe(0);
      expect(parseK8sCapacity(null)).toBe(0);
      expect(parseK8sCapacity('abc')).toBe(0);
    });

    it('formats bytes to readable capacity', () => {
      expect(formatCapacity(0)).toBe('0 B');
      expect(formatCapacity(1024)).toBe('1 KiB');
      expect(formatCapacity(1048576)).toBe('1 MiB');
      expect(formatCapacity(1073741824)).toBe('1 GiB');
      expect(formatCapacity(1099511627776)).toBe('1 TiB');
    });
  });

  describe('getNodeConditions', () => {
    it('extracts Ready condition', () => {
      expect(getNodeConditions(undefined)).toBe('NotReady');
      expect(getNodeConditions([])).toBe('NotReady');
      expect(getNodeConditions([{ type: 'Ready', status: 'True' }])).toBe('Ready');
      expect(
        getNodeConditions([
          { type: 'Ready', status: 'False', message: 'Kubelet has disk pressure' }
        ])
      ).toBe('Kubelet has disk pressure');
      expect(getNodeConditions([{ type: 'MemoryPressure', status: 'False' }])).toBe('NotReady');
    });
  });

  describe('extractPvSourceRows', () => {
    it('extracts CSI source', () => {
      const rows = extractPvSourceRows({
        csi: {
          driver: 'csi.driver.com',
          volumeHandle: 'vol-123',
          volumeAttributes: { env: 'prod' },
          fsType: 'ext4',
          readOnly: false
        }
      });
      expect(rows).toEqual([
        {
          label: 'Source Provider',
          value: 'Container Storage Interface',
          edit: {
            path: ['spec', 'csi'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Driver', value: 'csi.driver.com', mono: true },
        { label: 'Volume Handle', value: 'vol-123', mono: true },
        { label: 'env', value: 'prod' },
        { label: 'FS Type', value: 'ext4' },
        { label: 'Read Only', value: 'false' }
      ]);
    });

    it('extracts HostPath source', () => {
      const rows = extractPvSourceRows({
        hostPath: { path: '/var/data', type: 'Directory' }
      });
      expect(rows).toEqual([
        {
          label: 'Source Provider',
          value: 'HostPath',
          edit: {
            path: ['spec', 'hostPath'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Path', value: '/var/data', mono: true },
        { label: 'Type', value: 'Directory' }
      ]);
    });

    it('extracts NFS source', () => {
      const rows = extractPvSourceRows({
        nfs: { server: '192.168.1.10', path: '/nfs-share', readOnly: true }
      });
      expect(rows).toEqual([
        {
          label: 'Source Provider',
          value: 'NFS',
          edit: {
            path: ['spec', 'nfs'],
            control: { type: 'string' },
            lockedReason: 'cannot be changed after creation'
          }
        },
        { label: 'Server', value: '192.168.1.10', mono: true },
        { label: 'Path', value: '/nfs-share', mono: true },
        { label: 'Read Only', value: 'true' }
      ]);
    });

    it('returns null if no known source present', () => {
      expect(extractPvSourceRows({})).toBeNull();
      expect(extractPvSourceRows(undefined)).toBeNull();
    });
  });

  describe('formatNodeCapacityAllocatable', () => {
    it('formats standard and custom capacity and allocatable rows', () => {
      const lines = formatNodeCapacityAllocatable(
        {
          cpu: '4',
          memory: '16Gi',
          'ephemeral-storage': '50Gi',
          'hugepages-1Gi': '0',
          'hugepages-2Mi': '0',
          pods: '110',
          'nvidia.com/gpu': '1'
        },
        {
          cpu: '3.8',
          memory: '15.5Gi',
          'ephemeral-storage': '45Gi',
          'hugepages-1Gi': '0',
          'hugepages-2Mi': '0',
          pods: '110',
          'nvidia.com/gpu': '1'
        }
      );

      expect(lines).toContainEqual(['CPU', '4', '3.8']);
      expect(lines).toContainEqual(['Hugepages-1Gi', '0', '0']);
      expect(lines).toContainEqual(['Pods', '110', '110']);
      expect(lines).toContainEqual(['nvidia.com/gpu', '1', '1']);
    });
  });

  describe('formatConditionsTable', () => {
    it('creates table spec for conditions', () => {
      const result = formatConditionsTable(
        [
          {
            type: 'Ready',
            status: 'True',
            reason: 'KubeletReady',
            message: 'kubelet is posting ready status',
            lastHeartbeatTime: '2026-11-01T10:00:00Z'
          }
        ],
        'lastHeartbeatTime',
        'UTC'
      );

      expect(result).not.toBeNull();
      expect(result!.headers).toEqual(['Type', 'Status', 'Reason', 'Message', 'Last Heartbeat']);
      expect(result!.kinds).toEqual(['text', 'status', 'text', 'text', 'text']);
      expect(result!.lines).toEqual([
        ['Ready', 'True', 'KubeletReady', 'kubelet is posting ready status', '2026-11-01 10:00:00']
      ]);
    });
  });

  describe('makeKubeLink', () => {
    it('creates link target with namespace if provided', () => {
      expect(makeKubeLink('ServiceAccount', 'app-sa', 'prod')).toEqual({
        kind: 'ServiceAccount',
        name: 'app-sa',
        namespace: 'prod'
      });
      expect(makeKubeLink('Node', 'worker-1')).toEqual({
        kind: 'Node',
        name: 'worker-1'
      });
      expect(makeKubeLink('Node', '—')).toBeUndefined();
      expect(makeKubeLink('Node', '')).toBeUndefined();
    });
  });
});
