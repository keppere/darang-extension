import { describe, expect, it } from 'vitest';
import {
  base64Bytes,
  extractHpaMetrics,
  formatAge,
  formatCreated,
  parseK8sQuantity,
  parseNetworkPolicyEgressPeers,
  parseNetworkPolicyPeers,
  parseNetworkPolicyPorts,
  parseWebhookSelector,
  sizeText,
  utf8Length
} from './networkConfig.helpers';

describe('networkConfig.helpers', () => {
  describe('formatAge', () => {
    const baseNow = new Date('2026-01-02T12:00:00Z').getTime();

    it('returns "-" for empty or invalid timestamps', () => {
      expect(formatAge('', baseNow)).toBe('-');
      expect(formatAge('invalid-date', baseNow)).toBe('-');
    });

    it('formats seconds', () => {
      const ts = new Date(baseNow - 45 * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('45s');
    });

    it('formats minutes and seconds', () => {
      const ts = new Date(baseNow - (5 * 60 + 30) * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('5m30s');
    });

    it('formats exact minutes', () => {
      const ts = new Date(baseNow - 5 * 60 * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('5m');
    });

    it('formats hours and minutes', () => {
      const ts = new Date(baseNow - (2 * 3600 + 15 * 60) * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('2h15m');
    });

    it('formats days and hours', () => {
      const ts = new Date(baseNow - (3 * 86400 + 4 * 3600) * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('3d4h');
    });

    it('formats years and days', () => {
      const ts = new Date(baseNow - 400 * 86400 * 1000).toISOString();
      expect(formatAge(ts, baseNow)).toBe('1y35d');
    });
  });

  describe('formatCreated', () => {
    const baseNow = new Date('2026-01-02T12:00:00Z').getTime();

    it('returns "—" for invalid inputs', () => {
      expect(formatCreated(undefined, baseNow)).toBe('—');
      expect(formatCreated(null, baseNow)).toBe('—');
      expect(formatCreated('not-a-date', baseNow)).toBe('—');
    });

    it('returns age ago with localized date', () => {
      const ts = '2026-01-02T11:55:00Z';
      const res = formatCreated(ts, baseNow, 'UTC');
      expect(res).toBe('5m ago (2026-01-02 11:55:00)');
    });
  });

  describe('sizeText', () => {
    it('formats bytes, kB, and MB', () => {
      expect(sizeText(500)).toBe('500 B');
      expect(sizeText(2048)).toBe('2.0 kB');
      expect(sizeText(2 * 1024 * 1024)).toBe('2.0 MB');
    });
  });

  describe('utf8Length and base64Bytes', () => {
    it('computes utf8 string byte length', () => {
      expect(utf8Length('hello')).toBe(5);
      expect(utf8Length('🚀')).toBe(4);
    });

    it('computes base64 decoded byte length', () => {
      expect(base64Bytes('')).toBe(0);
      const b64 = Buffer.from('my-secret-token').toString('base64');
      expect(base64Bytes(b64)).toBe(15);
    });
  });

  describe('parseK8sQuantity', () => {
    it('parses milli, binary, and metric suffixes', () => {
      expect(parseK8sQuantity('500m')).toBe(0.5);
      expect(parseK8sQuantity('4')).toBe(4);
      expect(parseK8sQuantity('1Ki')).toBe(1024);
      expect(parseK8sQuantity('2Mi')).toBe(2 * 1024 * 1024);
      expect(parseK8sQuantity('1Gi')).toBe(1024 * 1024 * 1024);
      expect(parseK8sQuantity('1Ti')).toBe(1024 * 1024 * 1024 * 1024);
      expect(parseK8sQuantity('5k')).toBe(5000);
      expect(parseK8sQuantity('3M')).toBe(3000000);
      expect(parseK8sQuantity('2G')).toBe(2000000000);
      expect(parseK8sQuantity('')).toBe(0);
    });
  });

  describe('parseWebhookSelector', () => {
    it('returns "—" for empty selector', () => {
      expect(parseWebhookSelector(null)).toBe('—');
      expect(parseWebhookSelector({})).toBe('—');
    });

    it('formats matchExpressions and matchLabels', () => {
      const sel = {
        matchExpressions: [{ key: 'env', operator: 'In', values: ['prod', 'stage'] }],
        matchLabels: { app: 'web' }
      };
      const str = parseWebhookSelector(sel);
      expect(str).toContain('Match Expressions: env In [prod,stage]');
      expect(str).toContain('Match Labels: app=web');
    });
  });

  describe('parseNetworkPolicyPeers and Ports', () => {
    it('formats peers with ipBlock, namespaceSelector, podSelector', () => {
      const peers = [
        {
          ipBlock: { cidr: '192.168.1.0/24', except: ['192.168.1.1/32'] },
          namespaceSelector: { matchLabels: { role: 'frontend' } },
          podSelector: { matchLabels: { app: 'ui' } }
        }
      ];
      const desc = parseNetworkPolicyPeers(peers);
      expect(desc).toContain('ipBlock (cidr: 192.168.1.0/24, except: 192.168.1.1/32)');
      expect(desc).toContain('namespaceSelector (role=frontend)');
      expect(desc).toContain('podSelector (app=ui)');

      const egressDesc = parseNetworkPolicyEgressPeers(peers);
      expect(egressDesc).toBe(desc);
    });

    it('returns defaults for empty peers', () => {
      expect(parseNetworkPolicyPeers([])).toBe('All sources allowed');
      expect(parseNetworkPolicyEgressPeers([])).toBe('All targets allowed');
    });

    it('formats ports', () => {
      expect(parseNetworkPolicyPorts([])).toBe('All Ports');
      expect(
        parseNetworkPolicyPorts([
          { port: 80, protocol: 'TCP' },
          { port: 443, protocol: 'TCP' },
          { protocol: 'UDP' }
        ])
      ).toBe('80/TCP, 443/TCP, All/UDP');
    });
  });

  describe('extractHpaMetrics', () => {
    it('extracts v1 targetCPUUtilizationPercentage', () => {
      const spec = { targetCPUUtilizationPercentage: 80 };
      const status = { currentCPUUtilizationPercentage: 45 };
      const metrics = extractHpaMetrics(spec, status);
      expect(metrics).toEqual([
        {
          type: 'Resource',
          name: 'cpu',
          current: '45%',
          target: '80%'
        }
      ]);
    });

    it('extracts v2 Resource, ContainerResource, Pods, Object, External metrics', () => {
      const spec = {
        metrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 75 }
            }
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              target: { type: 'AverageValue', averageValue: '500Mi' }
            }
          },
          {
            type: 'ContainerResource',
            containerResource: {
              container: 'web',
              name: 'cpu',
              target: { type: 'Utilization', averageUtilization: 60 }
            }
          },
          {
            type: 'Pods',
            pods: {
              metric: { name: 'packets-per-second' },
              target: { averageValue: '1k' }
            }
          },
          {
            type: 'Object',
            object: {
              metric: { name: 'requests-per-sec' },
              target: { value: '200' }
            }
          },
          {
            type: 'External',
            external: {
              metric: { name: 'queue-length' },
              target: { averageValue: '30' }
            }
          }
        ]
      };

      const status = {
        currentMetrics: [
          {
            type: 'Resource',
            resource: {
              name: 'cpu',
              current: { averageUtilization: 50 }
            }
          },
          {
            type: 'Resource',
            resource: {
              name: 'memory',
              current: { averageValue: '450Mi' }
            }
          },
          {
            type: 'ContainerResource',
            containerResource: {
              container: 'web',
              name: 'cpu',
              current: { averageUtilization: 55 }
            }
          },
          {
            type: 'Pods',
            pods: {
              metric: { name: 'packets-per-second' },
              current: { averageValue: '800' }
            }
          },
          {
            type: 'Object',
            object: {
              metric: { name: 'requests-per-sec' },
              current: { value: '180' }
            }
          },
          {
            type: 'External',
            external: {
              metric: { name: 'queue-length' },
              current: { averageValue: '25' }
            }
          }
        ]
      };

      const metrics = extractHpaMetrics(spec, status);
      expect(metrics).toEqual([
        {
          type: 'Resource',
          name: 'cpu',
          current: '50%',
          target: '75%'
        },
        {
          type: 'Resource',
          name: 'memory',
          current: '450Mi',
          target: '500Mi'
        },
        {
          type: 'ContainerResource',
          name: 'web/cpu',
          current: '55%',
          target: '60%'
        },
        {
          type: 'Pods',
          name: 'packets-per-second',
          current: '800',
          target: '1k'
        },
        {
          type: 'Object',
          name: 'requests-per-sec',
          current: '180',
          target: '200'
        },
        {
          type: 'External',
          name: 'queue-length',
          current: '25',
          target: '30'
        }
      ]);
    });
  });
});
