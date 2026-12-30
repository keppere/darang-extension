import { describe, expect, it } from 'vitest';
import type { KubeObject } from '../columns/types';
import { valueAtPath } from './editHelpers';
import { NETWORK_CONFIG_OVERVIEWS } from './networkConfig';
import { STORAGE_ACCESS_CLUSTER_OVERVIEWS } from './storageAccessCluster';
import type { KindOverview, OverviewContext } from './types';
import { WORKLOAD_OVERVIEWS } from './workloads';

function getKindOverview(group: string, kind: string): KindOverview {
  const overview = NETWORK_CONFIG_OVERVIEWS.find(o => o.group === group && o.kind === kind);
  if (!overview) throw new Error(`Missing overview for ${group}/${kind}`);
  return overview;
}

const mockCtx: OverviewContext = { now: new Date('2026-01-01T00:10:00Z').getTime() };

describe('NETWORK_CONFIG_OVERVIEWS', () => {
  it('defines all 17 kinds', () => {
    expect(NETWORK_CONFIG_OVERVIEWS).toHaveLength(17);
  });

  // 1. Service
  describe('Service', () => {
    const ov = getKindOverview('', 'Service');

    it('summarizes realistic Service object with dedicated Ports table', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-service',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          type: 'ClusterIP',
          clusterIP: '10.96.0.1',
          clusterIPs: ['10.96.0.1'],
          ipFamilies: ['IPv4'],
          ipFamilyPolicy: 'SingleStack',
          internalTrafficPolicy: 'Cluster',
          externalTrafficPolicy: 'Local',
          ports: [
            { name: 'http', port: 80, targetPort: 8080, nodePort: 30080, protocol: 'TCP' },
            { name: 'https', port: 443, targetPort: 8443, protocol: 'TCP' }
          ],
          selector: { app: 'web', tier: 'frontend' },
          sessionAffinity: 'ClientIP'
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].mapEdit).toBeUndefined();

      const labels = sections[0].rows.map(r => r.label);
      expect(labels).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Type',
        'Session Affinity',
        'Cluster IP',
        'Cluster IPs',
        'IP Families',
        'IP Family Policy',
        'External IPs',
        'Internal Traffic Policy',
        'External Traffic Policy'
      ]);

      expect(sections[0].rows.find(r => r.label === 'Internal Traffic Policy')?.value).toBe(
        'Cluster'
      );
      expect(sections[0].rows.find(r => r.label === 'External Traffic Policy')?.value).toBe(
        'Local'
      );

      expect(sections[1].title).toBe('Selector');
      expect(sections[1].mapEdit).toEqual({ path: ['spec', 'selector'], label: 'Selector' });
      expect(sections[1].table).toBeUndefined();
      expect(sections[1].rows).toEqual([
        { label: 'app', value: 'web', mono: true },
        { label: 'tier', value: 'frontend', mono: true }
      ]);

      expect(sections[2].title).toBe('Ports');
      expect(sections[2].table?.headers).toEqual([
        'Name',
        'Port',
        'Target Port',
        'Node Port',
        'Protocol'
      ]);
      expect(sections[2].table?.kinds).toEqual(['text', 'number', 'text', 'text', 'text']);
      expect(sections[2].table?.lines).toEqual([
        ['http', '80', '8080', '30080', 'TCP'],
        ['https', '443', '8443', '—', 'TCP']
      ]);
      expect(sections[2].mapEdit).toBeUndefined();
    });

    it('summarizes Service without selector: first section has properties and no mapEdit, no Selector section', () => {
      const objWithoutSel: KubeObject = {
        metadata: { name: 'headless', namespace: 'default' },
        spec: { type: 'ClusterIP', clusterIP: 'None' }
      };
      const sections = ov.summarize(objWithoutSel, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections[0].rows.map(r => r.label)).toContain('Type');
      expect(sections.find(s => s.title === 'Selector')).toBeUndefined();
    });

    it('handles empty Service object safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].rows.find(r => r.label === 'Type')?.value).toBe('ClusterIP');
    });
  });

  // 2. Endpoints
  describe('Endpoints', () => {
    const ov = getKindOverview('', 'Endpoints');

    it('summarizes realistic Endpoints with addresses, kinds, links, and ports tables', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-ep',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        subsets: [
          {
            addresses: [
              {
                ip: '10.244.1.2',
                hostname: 'pod-1',
                targetRef: { kind: 'Pod', name: 'api-pod-1', namespace: 'default' },
                nodeName: 'node-worker-1'
              }
            ],
            notReadyAddresses: [
              {
                ip: '10.244.1.3',
                targetRef: { kind: 'Pod', name: 'api-pod-2' }
              }
            ],
            ports: [{ name: 'http', port: 3000, protocol: 'TCP' }]
          }
        ]
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Associated Service'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Associated Service')?.link).toEqual({
        kind: 'Service',
        name: 'my-ep',
        namespace: 'default'
      });

      expect(sections[1].title).toBe('Addresses');
      expect(sections[1].table?.headers).toEqual(['IP', 'Hostname', 'Target', 'Node', 'Ready']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'link', 'link', 'status']);
      expect(sections[1].table?.lines).toEqual([
        ['10.244.1.2', 'pod-1', 'api-pod-1', 'node-worker-1', 'True'],
        ['10.244.1.3', '—', 'api-pod-2', '—', 'False']
      ]);
      expect(sections[1].table?.links).toEqual([
        [
          undefined,
          undefined,
          { kind: 'Pod', name: 'api-pod-1', namespace: 'default' },
          { kind: 'Node', name: 'node-worker-1' },
          undefined
        ],
        [
          undefined,
          undefined,
          { kind: 'Pod', name: 'api-pod-2', namespace: 'default' },
          undefined,
          undefined
        ]
      ]);

      expect(sections[2].title).toBe('Ports');
      expect(sections[2].table?.headers).toEqual(['Port', 'Name', 'Protocol']);
      expect(sections[2].table?.kinds).toEqual(['number', 'text', 'text']);
      expect(sections[2].table?.lines).toEqual([['3000', 'http', 'TCP']]);
    });

    it('handles empty Endpoints safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 3. EndpointSlice
  describe('EndpointSlice', () => {
    const ov = getKindOverview('discovery.k8s.io', 'EndpointSlice');

    it('summarizes realistic EndpointSlice with links, kinds and statuses', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-slice',
          namespace: 'default',
          labels: { 'kubernetes.io/service-name': 'web-svc' },
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        addressType: 'IPv4',
        endpoints: [
          {
            addresses: ['10.244.0.10'],
            conditions: { ready: true },
            targetRef: { kind: 'Pod', name: 'web-pod-1' },
            nodeName: 'node-1',
            zone: 'us-east-1a'
          },
          {
            addresses: ['10.244.0.11'],
            conditions: { ready: false },
            nodeName: 'node-2'
          }
        ],
        ports: [{ name: 'http', port: 80, protocol: 'TCP', appProtocol: 'http' }]
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Service',
        'Address Type'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Service')?.link).toEqual({
        kind: 'Service',
        name: 'web-svc',
        namespace: 'default'
      });

      expect(sections[1].title).toBe('Endpoints');
      expect(sections[1].table?.headers).toEqual(['Addresses', 'Ready', 'Target', 'Node', 'Zone']);
      expect(sections[1].table?.kinds).toEqual(['text', 'status', 'link', 'link', 'text']);
      expect(sections[1].table?.lines).toEqual([
        ['10.244.0.10', 'True', 'web-pod-1', 'node-1', 'us-east-1a'],
        ['10.244.0.11', 'False', '—', 'node-2', '—']
      ]);
      expect(sections[1].table?.links).toEqual([
        [
          undefined,
          undefined,
          { kind: 'Pod', name: 'web-pod-1', namespace: 'default' },
          { kind: 'Node', name: 'node-1' },
          undefined
        ],
        [undefined, undefined, undefined, { kind: 'Node', name: 'node-2' }, undefined]
      ]);

      expect(sections[2].title).toBe('Ports');
      expect(sections[2].table?.headers).toEqual(['Name', 'Port', 'Protocol', 'App Protocol']);
      expect(sections[2].table?.kinds).toEqual(['text', 'number', 'text', 'text']);
      expect(sections[2].table?.lines).toEqual([['http', '80', 'TCP', 'http']]);
    });

    it('handles empty EndpointSlice safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].rows.find(r => r.label === 'Address Type')?.value).toBe('IPv4');
    });
  });

  // 4. Ingress
  describe('Ingress', () => {
    const ov = getKindOverview('networking.k8s.io', 'Ingress');

    it('summarizes realistic Ingress with rules and TLS tables matching round 2 specs', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-ingress',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          ingressClassName: 'nginx',
          defaultBackend: {
            service: { name: 'fallback-svc', port: { number: 80 } }
          },
          rules: [
            {
              host: 'example.com',
              http: {
                paths: [
                  {
                    path: '/api',
                    pathType: 'Prefix',
                    backend: {
                      service: { name: 'api-svc', port: { number: 8080 } }
                    }
                  }
                ]
              }
            }
          ],
          tls: [{ hosts: ['example.com'], secretName: 'example-tls' }]
        },
        status: {
          loadBalancer: {
            ingress: [{ ip: '34.120.0.1' }]
          }
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Ingress Class',
        'Default Backend',
        'Ports',
        'Load Balancers'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Ingress Class')?.link).toEqual({
        kind: 'IngressClass',
        name: 'nginx'
      });
      expect(sections[0].rows.find(r => r.label === 'Default Backend')?.link).toEqual({
        kind: 'Service',
        name: 'fallback-svc',
        namespace: 'default'
      });

      expect(sections[1].title).toBe('Rules');
      expect(sections[1].table?.headers).toEqual([
        'Host',
        'Path',
        'Path Type',
        'Backend Service',
        'Port'
      ]);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'text', 'link', 'text']);
      expect(sections[1].table?.lines).toEqual([
        ['example.com', '/api', 'Prefix', 'api-svc', '8080']
      ]);
      expect(sections[1].table?.links).toEqual([
        [
          undefined,
          undefined,
          undefined,
          { kind: 'Service', name: 'api-svc', namespace: 'default' },
          undefined
        ]
      ]);

      expect(sections[2].title).toBe('TLS');
      expect(sections[2].table?.headers).toEqual(['Hosts', 'Secret']);
      expect(sections[2].table?.kinds).toEqual(['text', 'link']);
      expect(sections[2].table?.lines).toEqual([['example.com', 'example-tls']]);
      expect(sections[2].table?.links).toEqual([
        [undefined, { kind: 'Secret', name: 'example-tls', namespace: 'default' }]
      ]);
    });

    it('handles empty Ingress safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 5. IngressClass
  describe('IngressClass', () => {
    const ov = getKindOverview('networking.k8s.io', 'IngressClass');

    it('summarizes IngressClass with Parameters section and warning tone on default', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'nginx-class',
          annotations: { 'ingressclass.kubernetes.io/is-default-class': 'true' },
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          controller: 'k8s.io/ingress-nginx',
          parameters: {
            name: 'nginx-params',
            kind: 'IngressParameters',
            scope: 'Cluster',
            apiGroup: 'k8s.nginx.org'
          }
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Default Class',
        'Controller'
      ]);
      const defaultRow = sections[0].rows.find(r => r.label === 'Default Class');
      expect(defaultRow?.value).toBe('Yes');
      expect(defaultRow?.tone).toBe('warn');

      expect(sections[1].title).toBe('Parameters');
      expect(sections[1].rows.map(r => r.label)).toEqual(['Name', 'Scope', 'Kind', 'API Group']);
      const paramNameRow = sections[1].rows.find(r => r.label === 'Name');
      expect(paramNameRow?.value).toBe('nginx-params');
      expect(paramNameRow?.link).toEqual({ kind: 'IngressParameters', name: 'nginx-params' });
    });

    it('omits empty Parameters section on IngressClass without parameters', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].title).toBeUndefined();
    });
  });

  // 6. NetworkPolicy
  describe('NetworkPolicy', () => {
    const ov = getKindOverview('networking.k8s.io', 'NetworkPolicy');

    it('summarizes Ingress and Egress rules with column kinds and policy types', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'np-web',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          podSelector: { matchLabels: { role: 'frontend' } },
          policyTypes: ['Ingress', 'Egress'],
          ingress: [
            {
              ports: [{ port: 80, protocol: 'TCP' }],
              from: [{ podSelector: { matchLabels: { role: 'gateway' } } }]
            }
          ],
          egress: [
            {
              ports: [{ port: 5432, protocol: 'TCP' }],
              to: [{ ipBlock: { cidr: '10.0.0.0/24' } }]
            }
          ]
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(4);
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Policy Types'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Policy Types')?.value).toBe('Ingress, Egress');

      expect(sections[1].title).toBe('Pod Selector');
      expect(sections[1].mapEdit).toEqual({
        path: ['spec', 'podSelector', 'matchLabels'],
        label: 'Pod Selector'
      });
      expect(sections[1].table).toBeUndefined();
      expect(sections[1].rows).toEqual([{ label: 'role', value: 'frontend', mono: true }]);

      expect(sections[2].title).toBe('Ingress');
      expect(sections[2].table?.headers).toEqual(['Ports', 'From']);
      expect(sections[2].table?.kinds).toEqual(['text', 'text']);
      expect(sections[2].table?.lines).toEqual([['80/TCP', 'podSelector (role=gateway)']]);
      expect(sections[2].mapEdit).toBeUndefined();

      expect(sections[3].title).toBe('Egress');
      expect(sections[3].table?.headers).toEqual(['Ports', 'To']);
      expect(sections[3].table?.kinds).toEqual(['text', 'text']);
      expect(sections[3].table?.lines).toEqual([['5432/TCP', 'ipBlock (cidr: 10.0.0.0/24)']]);
      expect(sections[3].mapEdit).toBeUndefined();
    });

    it('summarizes NetworkPolicy with podSelector: {} (selects all pods): carries mapEdit with empty rows', () => {
      const objAll: KubeObject = {
        metadata: { name: 'allow-all', namespace: 'default' },
        spec: {
          podSelector: {},
          policyTypes: ['Ingress']
        }
      };
      const sections = ov.summarize(objAll, mockCtx);
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Policy Types'
      ]);

      expect(sections[1].title).toBe('Pod Selector');
      expect(sections[1].mapEdit).toEqual({
        path: ['spec', 'podSelector', 'matchLabels'],
        label: 'Pod Selector'
      });
      expect(sections[1].rows).toEqual([]);
      expect(sections[1].table).toBeUndefined();
      // With editing off the empty block still says what an empty selector means.
      expect(sections[1].emptyText).toBe('Selects all pods ({})');
    });

    it('handles empty rules as blocking traffic', () => {
      const obj: KubeObject = {
        metadata: { name: 'deny-all' },
        spec: {
          policyTypes: ['Ingress', 'Egress'],
          ingress: [],
          egress: []
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections[2].table?.lines[0][1]).toContain('No ingress allowed');
      expect(sections[3].table?.lines[0][1]).toContain('No egress allowed');
    });
  });

  // 7. ConfigMap
  describe('ConfigMap', () => {
    const ov = getKindOverview('', 'ConfigMap');

    it('summarizes Data table with mapEdit for mutable ConfigMap and Binary Data table', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-cm',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        data: {
          'config.json': '{"hello":"world"}'
        },
        binaryData: {
          'blob.bin': 'AAAA'
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].mapEdit).toBeUndefined();

      expect(sections[1].title).toBe('Data');
      expect(sections[1].mapEdit).toEqual({ path: ['data'], label: 'Data' });
      expect(sections[1].rows).toEqual([]);
      expect(sections[1].table?.headers).toEqual(['Key', 'Value']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text']);
      expect(sections[1].table?.lines).toEqual([['config.json', '{"hello":"world"}']]);

      expect(sections[2].title).toBe('Binary Data');
      expect(sections[2].table?.headers).toEqual(['Key', 'Size']);
      expect(sections[2].table?.kinds).toEqual(['text', 'text']);
      expect(sections[2].table?.lines).toEqual([['blob.bin', '3 B']]);
      expect(sections[2].mapEdit).toBeUndefined();
    });

    it('summarizes immutable ConfigMap with table and no mapEdit', () => {
      const obj: KubeObject = {
        metadata: { name: 'imm-cm', namespace: 'default' },
        immutable: true,
        data: { 'app.conf': 'port=8080' }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections[1].title).toBe('Data');
      expect(sections[1].rows).toEqual([]);
      expect(sections[1].mapEdit).toBeUndefined();
      expect(sections[1].table?.headers).toEqual(['Key', 'Value']);
      expect(sections[1].table?.lines).toEqual([['app.conf', 'port=8080']]);
    });

    it('handles empty ConfigMap safely by omitting empty data sections', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections.find(s => s.title === 'Data')).toBeUndefined();
    });
  });

  // 8. Secret
  describe('Secret', () => {
    const ov = getKindOverview('', 'Secret');

    it('NEVER prints secret values, only key names and sizes, and supports immutable', () => {
      const rawSecretValue = 'super-secret-password-12345';
      const b64Value = Buffer.from(rawSecretValue).toString('base64');

      const obj: KubeObject = {
        metadata: {
          name: 'db-secret',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        type: 'kubernetes.io/basic-auth',
        immutable: true,
        data: {
          password: b64Value
        },
        stringData: {
          token: 'sensitive-token'
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      const fullText = JSON.stringify(sections);

      // Verify that plain text or base64 secret values are NEVER present
      expect(fullText).not.toContain(rawSecretValue);
      expect(fullText).not.toContain(b64Value);
      expect(fullText).not.toContain('sensitive-token');

      // Properties checks
      expect(sections[0].rows.find(r => r.label === 'Secret Type')?.value).toBe(
        'kubernetes.io/basic-auth'
      );
      expect(sections[0].rows.find(r => r.label === 'Immutable')?.value).toBe('true');

      // Keys and sizes ARE present
      expect(sections).toHaveLength(2);
      expect(sections[1].title).toBe('Data');
      expect(sections[1].table?.headers).toEqual(['Key', 'Size']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text']);
      expect(sections[1].table?.lines).toEqual([
        ['password', `${rawSecretValue.length} B`],
        ['token', `${'sensitive-token'.length} B`]
      ]);
    });

    it('leaves out the sizes of a stored Secret, whose values come redacted', () => {
      const sections = ov.summarize(
        { metadata: { name: 's' }, type: 'Opaque', data: { password: '<redacted>' } } as KubeObject,
        mockCtx
      );
      expect(sections.find(section => section.title === 'Data')).toBeUndefined();
    });

    it('handles stripped/empty secret safely', () => {
      const obj: KubeObject = {
        metadata: { name: 'empty-secret' },
        type: 'Opaque'
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].rows.find(r => r.label === 'Secret Type')?.value).toBe('Opaque');
    });
  });

  // 9. ResourceQuota
  describe('ResourceQuota', () => {
    const ov = getKindOverview('', 'ResourceQuota');

    it('summarizes Quotas with percentage numeric column and scopes', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'compute-quota',
          namespace: 'team-a',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          hard: { cpu: '4', memory: '8Gi' },
          scopes: ['NotBestEffort']
        },
        status: {
          hard: { cpu: '4', memory: '8Gi' },
          used: { cpu: '2', memory: '4Gi' }
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[0].mapEdit).toBeUndefined();
      expect(sections[0].rows.find(r => r.label === 'Scopes')?.value).toBe('NotBestEffort');

      expect(sections[1].title).toBe('Quotas');
      expect(sections[1].mapEdit).toBeUndefined();
      expect(sections[1].table?.headers).toEqual(['Resource', 'Used', 'Hard', '%']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'text', 'number']);
      expect(sections[1].table?.lines).toEqual([
        ['cpu', '2', '4', '50'],
        ['memory', '4Gi', '8Gi', '50']
      ]);
    });

    it('handles empty ResourceQuota safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 10. LimitRange
  describe('LimitRange', () => {
    const ov = getKindOverview('', 'LimitRange');

    it('summarizes LimitRange in a single Limits table with column kinds', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'limits-1',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          limits: [
            {
              type: 'Container',
              min: { cpu: '100m', memory: '128Mi' },
              max: { cpu: '2', memory: '1Gi' },
              default: { cpu: '500m', memory: '512Mi' },
              defaultRequest: { cpu: '200m', memory: '256Mi' },
              maxLimitRequestRatio: { cpu: '4' }
            }
          ]
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[1].title).toBe('Limits');
      expect(sections[1].table?.headers).toEqual([
        'Type',
        'Resource',
        'Min',
        'Max',
        'Default',
        'Default Request',
        'Ratio'
      ]);
      expect(sections[1].table?.kinds).toEqual([
        'text',
        'text',
        'text',
        'text',
        'text',
        'text',
        'text'
      ]);
      expect(sections[1].table?.lines).toEqual([
        ['Container', 'cpu', '100m', '2', '500m', '200m', '4'],
        ['Container', 'memory', '128Mi', '1Gi', '512Mi', '256Mi', '—']
      ]);
    });

    it('handles empty LimitRange safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 11. HorizontalPodAutoscaler
  describe('HorizontalPodAutoscaler', () => {
    const ov = getKindOverview('autoscaling', 'HorizontalPodAutoscaler');

    it('summarizes HPA with reference link, metrics table and Behavior section', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-hpa',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          scaleTargetRef: { kind: 'Deployment', name: 'web' },
          minReplicas: 2,
          maxReplicas: 10,
          targetCPUUtilizationPercentage: 80,
          behavior: {
            scaleUp: {
              stabilizationWindowSeconds: 0,
              selectPolicy: 'Max'
            },
            scaleDown: {
              stabilizationWindowSeconds: 300,
              selectPolicy: 'Min'
            }
          }
        },
        status: {
          currentReplicas: 3,
          desiredReplicas: 4,
          currentCPUUtilizationPercentage: 50,
          conditions: [{ type: 'AbleToScale', status: 'True' }]
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      const refRow = sections[0].rows.find(r => r.label === 'Reference');
      expect(refRow?.value).toBe('Deployment/web');
      expect(refRow?.link).toEqual({ kind: 'Deployment', name: 'web', namespace: 'default' });

      expect(sections[0].rows.find(r => r.label === 'Replicas')?.value).toBe(
        '3 current / 4 desired'
      );
      expect(sections[0].rows.find(r => r.label === 'Status')?.value).toBe('AbleToScale');

      expect(sections[1].title).toBe('Configured Metrics');
      expect(sections[1].table?.headers).toEqual(['Type', 'Name', 'Current', 'Target']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'text', 'text']);
      expect(sections[1].table?.lines).toEqual([['Resource', 'cpu', '50%', '80%']]);

      expect(sections[2].title).toBe('Behavior');
      expect(sections[2].rows).toEqual([
        { label: 'Scale Up Stabilization Window', value: '0s' },
        { label: 'Scale Up Select Policy', value: 'Max' },
        { label: 'Scale Down Stabilization Window', value: '300s' },
        { label: 'Scale Down Select Policy', value: 'Min' }
      ]);
    });

    it('handles empty HPA safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 12. PodDisruptionBudget
  describe('PodDisruptionBudget', () => {
    const ov = getKindOverview('policy', 'PodDisruptionBudget');

    it('summarizes PDB properties with ok tone when disruptions allowed > 0', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-pdb',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          minAvailable: '50%',
          selector: { matchLabels: { app: 'web' } }
        },
        status: {
          currentHealthy: 3,
          desiredHealthy: 2,
          disruptionsAllowed: 1,
          expectedPods: 4
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[0].title).toBeUndefined();
      expect(sections[0].mapEdit).toBeUndefined();
      const labels = sections[0].rows.map(r => r.label);
      expect(labels).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Min Available',
        'Max Unavailable',
        'Current Healthy',
        'Desired Healthy',
        'Disruptions Allowed',
        'Total Expected Pods'
      ]);
      const disRow = sections[0].rows.find(r => r.label === 'Disruptions Allowed');
      expect(disRow?.value).toBe('1');
      expect(disRow?.tone).toBe('ok');

      expect(sections[1].title).toBe('Selector');
      expect(sections[1].mapEdit).toEqual({
        path: ['spec', 'selector', 'matchLabels'],
        label: 'Selector'
      });
      expect(sections[1].table).toBeUndefined();
      expect(sections[1].rows).toEqual([{ label: 'app', value: 'web', mono: true }]);
    });

    it('keeps a one-line Selector row when the selector has no matchLabels to edit as a grid', () => {
      const obj: KubeObject = {
        metadata: { name: 'expr-pdb', namespace: 'default' },
        spec: {
          minAvailable: 1,
          selector: { matchExpressions: [{ key: 'tier', operator: 'In', values: ['web'] }] }
        },
        status: {}
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].mapEdit).toBeUndefined();
      const selector = sections[0].rows.find(r => r.label === 'Selector');
      expect(selector).toBeDefined();
      expect(selector?.value).toContain('tier');
    });

    it('gives warn tone when disruptionsAllowed is 0', () => {
      const obj: KubeObject = {
        metadata: { name: 'zero-pdb', namespace: 'default' },
        status: { disruptionsAllowed: 0 }
      };
      const sections = ov.summarize(obj, mockCtx);
      const disRow = sections[0].rows.find(r => r.label === 'Disruptions Allowed');
      expect(disRow?.value).toBe('0');
      expect(disRow?.tone).toBe('warn');
    });

    it('handles empty PDB safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 13. PriorityClass
  describe('PriorityClass', () => {
    const ov = getKindOverview('scheduling.k8s.io', 'PriorityClass');

    it('summarizes PriorityClass properties with ok tone on global default', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'high-priority',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        value: 1000000,
        globalDefault: true,
        preemptionPolicy: 'PreemptLowerPriority',
        description: 'High priority workloads'
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(1);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Value',
        'Global Default',
        'Preemption Policy',
        'Description'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Value')?.value).toBe('1,000,000');
      const defaultRow = sections[0].rows.find(r => r.label === 'Global Default');
      expect(defaultRow?.value).toBe('true');
      expect(defaultRow?.tone).toBe('ok');
    });

    it('handles empty PriorityClass safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 14. RuntimeClass
  describe('RuntimeClass', () => {
    const ov = getKindOverview('node.k8s.io', 'RuntimeClass');

    it('summarizes RuntimeClass properties and Tolerations table', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'kata',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        handler: 'kata-runtime',
        overhead: { podFixed: { cpu: '100m', memory: '128Mi' } },
        scheduling: {
          nodeSelector: { 'kata-enabled': 'true' },
          tolerations: [
            {
              key: 'kata',
              operator: 'Equal',
              value: 'enabled',
              effect: 'NoSchedule',
              tolerationSeconds: 300
            }
          ]
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(2);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Handler',
        'Overhead',
        'Node Selector',
        'Tolerations'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Overhead')?.value).toBe(
        'CPU: 100m, Memory: 128Mi'
      );
      expect(sections[0].rows.find(r => r.label === 'Node Selector')?.value).toBe(
        'kata-enabled=true'
      );
      expect(sections[0].rows.find(r => r.label === 'Tolerations')?.value).toBe('1 Tolerations');

      expect(sections[1].title).toBe('Tolerations');
      expect(sections[1].table?.headers).toEqual(['Key', 'Operator', 'Value', 'Effect', 'Seconds']);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'text', 'text', 'text']);
      expect(sections[1].table?.lines).toEqual([['kata', 'Equal', 'enabled', 'NoSchedule', '300']]);
    });

    it('handles empty RuntimeClass safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 15. Lease
  describe('Lease', () => {
    const ov = getKindOverview('coordination.k8s.io', 'Lease');

    it('summarizes Lease properties with Node link and age times', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'node-1',
          namespace: 'kube-node-lease',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          holderIdentity: 'node-1',
          leaseDurationSeconds: 40,
          renewTime: '2026-01-01T00:05:00Z',
          acquireTime: '2026-01-01T00:00:00Z',
          leaseTransitions: 2
        }
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(1);
      const labels = sections[0].rows.map(r => r.label);
      expect(labels).toEqual([
        'Created',
        'Name',
        'Namespace',
        'Holder Identity',
        'Lease Duration Seconds',
        'Renew Time',
        'Acquire Time',
        'Transitions'
      ]);
      const holderRow = sections[0].rows.find(r => r.label === 'Holder Identity');
      expect(holderRow?.value).toBe('node-1');
      expect(holderRow?.link).toEqual({ kind: 'Node', name: 'node-1' });

      expect(sections[0].rows.find(r => r.label === 'Lease Duration Seconds')?.value).toBe('40s');
      expect(sections[0].rows.find(r => r.label === 'Renew Time')?.value).toContain('ago');
      expect(sections[0].rows.find(r => r.label === 'Acquire Time')?.value).toContain('ago');
      expect(sections[0].rows.find(r => r.label === 'Transitions')?.value).toBe('2');
    });

    it('handles empty Lease safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 16. MutatingWebhookConfiguration
  describe('MutatingWebhookConfiguration', () => {
    const ov = getKindOverview('admissionregistration.k8s.io', 'MutatingWebhookConfiguration');

    it('summarizes Webhooks table with clientConfig service link and per-webhook sections with rules', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'sidecar-injector',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        apiVersion: 'admissionregistration.k8s.io/v1',
        webhooks: [
          {
            name: 'sidecar.k8s.io',
            failurePolicy: 'Fail',
            sideEffects: 'None',
            timeoutSeconds: 15,
            clientConfig: {
              service: { name: 'sidecar-service', namespace: 'default', path: '/mutate' }
            },
            matchPolicy: 'Equivalent',
            rules: [
              {
                operations: ['CREATE'],
                apiGroups: [''],
                apiVersions: ['v1'],
                resources: ['pods'],
                scope: 'Namespaced'
              }
            ]
          }
        ]
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[0].rows.map(r => r.label)).toEqual([
        'Created',
        'Name',
        'Webhooks Count',
        'API Version'
      ]);
      expect(sections[0].rows.find(r => r.label === 'Webhooks Count')?.value).toBe('1');

      // Section 1: Summary table
      expect(sections[1].title).toBe('Webhooks');
      expect(sections[1].table?.headers).toEqual([
        'Name',
        'Failure Policy',
        'Side Effects',
        'Timeout',
        'Rules Count',
        'Client Config'
      ]);
      expect(sections[1].table?.kinds).toEqual(['text', 'text', 'text', 'text', 'number', 'link']);
      expect(sections[1].table?.lines).toEqual([
        ['sidecar.k8s.io', 'Fail', 'None', '15s', '1', 'default/sidecar-service/mutate']
      ]);
      expect(sections[1].table?.links).toEqual([
        [
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          { kind: 'Service', name: 'sidecar-service', namespace: 'default' }
        ]
      ]);

      // Section 2: Per-webhook section
      expect(sections[2].title).toBe('Webhook: sidecar.k8s.io');
      expect(sections[2].group).toBe('sidecar.k8s.io');
      expect(sections[2].rows.find(r => r.label === 'Client Config')?.link).toEqual({
        kind: 'Service',
        name: 'sidecar-service',
        namespace: 'default'
      });
      expect(sections[2].table?.headers).toEqual([
        'Operations',
        'API Groups',
        'API Versions',
        'Resources',
        'Scope'
      ]);
      expect(sections[2].table?.kinds).toEqual(['text', 'text', 'text', 'text', 'text']);
      expect(sections[2].table?.lines).toEqual([['CREATE', '', 'v1', 'pods', 'Namespaced']]);
    });

    it('handles empty MutatingWebhookConfiguration safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // 17. ValidatingWebhookConfiguration
  describe('ValidatingWebhookConfiguration', () => {
    const ov = getKindOverview('admissionregistration.k8s.io', 'ValidatingWebhookConfiguration');

    it('summarizes Webhooks table with URL and per-webhook section with rules', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'cert-manager-webhook',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        webhooks: [
          {
            name: 'webhook.cert-manager.io',
            failurePolicy: 'Ignore',
            sideEffects: 'NoneOnDryRun',
            timeoutSeconds: 10,
            clientConfig: {
              url: 'https://cert-manager-webhook.cert-manager.svc:443/validate'
            },
            rules: [
              {
                operations: ['CREATE', 'UPDATE'],
                apiGroups: ['cert-manager.io'],
                apiVersions: ['v1'],
                resources: ['certificates', 'issuers'],
                scope: '*'
              }
            ]
          }
        ]
      };

      const sections = ov.summarize(obj, mockCtx);
      expect(sections).toHaveLength(3);
      expect(sections[1].title).toBe('Webhooks');
      expect(sections[1].table?.lines).toEqual([
        [
          'webhook.cert-manager.io',
          'Ignore',
          'NoneOnDryRun',
          '10s',
          '1',
          'https://cert-manager-webhook.cert-manager.svc:443/validate'
        ]
      ]);
      expect(sections[1].table?.links).toEqual([
        [undefined, undefined, undefined, undefined, undefined, undefined]
      ]);

      expect(sections[2].title).toBe('Webhook: webhook.cert-manager.io');
      expect(sections[2].table?.lines).toEqual([
        ['CREATE, UPDATE', 'cert-manager.io', 'v1', 'certificates, issuers', '*']
      ]);
    });

    it('handles empty ValidatingWebhookConfiguration safely', () => {
      const sections = ov.summarize({}, mockCtx);
      expect(sections).toHaveLength(1);
    });
  });

  // ── Task B4b: Editable Descriptors Specification ───────────────────────────
  describe('Editable descriptors (Task B4b)', () => {
    // 1. Service
    describe('Service editable descriptors', () => {
      const ov = getKindOverview('', 'Service');
      const sample: KubeObject = {
        metadata: {
          name: 'my-service',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          type: 'ClusterIP',
          clusterIP: '10.96.0.1',
          clusterIPs: ['10.96.0.1'],
          ipFamilies: ['IPv4'],
          ipFamilyPolicy: 'SingleStack',
          internalTrafficPolicy: 'Cluster',
          externalTrafficPolicy: 'Local',
          ports: [
            { name: 'http', port: 80, targetPort: 8080, nodePort: 30080, protocol: 'TCP' },
            { name: 'https', port: 443, targetPort: 8443, protocol: 'TCP' }
          ],
          selector: { app: 'web', tier: 'frontend' },
          sessionAffinity: 'ClientIP'
        }
      };

      it('lists expected row edits with correct control types and valid manifest paths', () => {
        const sections = ov.summarize(sample, mockCtx);
        const rowsWithEdit = sections.flatMap(s => s.rows).filter(r => r.edit);

        const expectedEdits: Array<{ label: string; type: string }> = [
          { label: 'Type', type: 'enum' },
          { label: 'Session Affinity', type: 'enum' },
          { label: 'Cluster IP', type: 'string' },
          { label: 'Cluster IPs', type: 'stringList' },
          { label: 'IP Families', type: 'stringList' },
          { label: 'External Traffic Policy', type: 'enum' }
        ];

        expect(rowsWithEdit.map(r => ({ label: r.label, type: r.edit!.control.type }))).toEqual(
          expectedEdits
        );

        for (const row of rowsWithEdit) {
          if (!row.edit!.unset) {
            expect(valueAtPath(sample, row.edit!.path)).not.toBeUndefined();
          }
        }
      });

      it('asserts immutable properties carry lockedReason', () => {
        const sections = ov.summarize(sample, mockCtx);
        const lockedRows = sections.flatMap(s => s.rows).filter(r => r.edit?.lockedReason);
        expect(lockedRows.map(r => r.label)).toEqual(['Cluster IP', 'Cluster IPs', 'IP Families']);
        for (const row of lockedRows) {
          expect(row.edit!.lockedReason).toContain('cannot be changed after creation');
        }
      });

      it('asserts derived and status rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        const derivedLabels = [
          'Created',
          'Name',
          'Namespace',
          'Selector',
          'IP Family Policy',
          'External IPs',
          'Internal Traffic Policy'
        ];
        for (const label of derivedLabels) {
          const matching = sections[0].rows.filter(r => r.label === label);
          for (const row of matching) {
            expect(row.edit).toBeUndefined();
          }
        }
      });

      it('asserts unset rows appear when absent and are replaced when present', () => {
        const emptyObj: KubeObject = { metadata: { name: 'headless' }, spec: {} };
        const sectionsEmpty = ov.summarize(emptyObj, mockCtx);
        const unsetTraffic = sectionsEmpty[0].rows.find(r => r.label === 'External Traffic Policy');
        expect(unsetTraffic?.edit?.unset).toBe(true);
        expect(unsetTraffic?.value).toBe('—');

        const withTraffic: KubeObject = {
          metadata: { name: 'web' },
          spec: { externalTrafficPolicy: 'Cluster' }
        };
        const sectionsWith = ov.summarize(withTraffic, mockCtx);
        const setTraffic = sectionsWith[0].rows.find(r => r.label === 'External Traffic Policy');
        expect(setTraffic?.edit?.unset).toBeUndefined();
        expect(setTraffic?.value).toBe('Cluster');
      });

      it('asserts ExternalName service edits externalName string', () => {
        const extUnset: KubeObject = {
          metadata: { name: 'ext' },
          spec: { type: 'ExternalName' }
        };
        const secUnset = ov.summarize(extUnset, mockCtx);
        const extRowUnset = secUnset[0].rows.find(r => r.label === 'External Name');
        expect(extRowUnset?.edit?.unset).toBe(true);
        expect(extRowUnset?.edit?.control.type).toBe('string');

        const extSet: KubeObject = {
          metadata: { name: 'ext' },
          spec: { type: 'ExternalName', externalName: 'api.example.com' }
        };
        const secSet = ov.summarize(extSet, mockCtx);
        const extRowSet = secSet[0].rows.find(r => r.label === 'External Name');
        expect(extRowSet?.edit?.unset).toBeUndefined();
        expect(extRowSet?.value).toBe('api.example.com');
        expect(valueAtPath(extSet, extRowSet!.edit!.path)).toBe('api.example.com');
      });

      it('asserts selector is exposed as section mapEdit and ports as table.edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].mapEdit).toBeUndefined();

        const selSec = sections.find(s => s.title === 'Selector');
        expect(selSec?.mapEdit).toEqual({ path: ['spec', 'selector'], label: 'Selector' });
        expect(selSec?.table).toBeUndefined();

        const portsSec = sections.find(s => s.title === 'Ports');
        expect(portsSec?.table?.edit).toBeDefined();
        expect(portsSec?.table?.edit?.path).toEqual(['spec', 'ports']);
        expect(portsSec?.table?.edit?.addable).toBe(true);
        expect(portsSec?.table?.edit?.removable).toBe(true);
        expect(portsSec?.table?.edit?.key).toBeUndefined();
        expect(portsSec?.table?.edit?.columns).toEqual([
          undefined,
          { field: ['port'], control: { type: 'int', min: 1, max: 65535 } },
          { field: ['targetPort'], control: { type: 'intOrString' } },
          { field: ['nodePort'], control: { type: 'int', min: 1, max: 65535 } },
          undefined
        ]);
      });
    });

    // 2. Endpoints & 3. EndpointSlice
    describe('Endpoints and EndpointSlice (read-only control plane)', () => {
      it('asserts Endpoints has no edits on rows, sections, or tables', () => {
        const ov = getKindOverview('', 'Endpoints');
        const epObj: KubeObject = {
          metadata: { name: 'ep', namespace: 'default' },
          subsets: [{ addresses: [{ ip: '10.0.0.1' }], ports: [{ port: 80 }] }]
        };
        const sections = ov.summarize(epObj, mockCtx);
        for (const s of sections) {
          expect(s.mapEdit).toBeUndefined();
          expect(s.table?.edit).toBeUndefined();
          for (const r of s.rows) expect(r.edit).toBeUndefined();
        }
      });

      it('asserts EndpointSlice has no edits on rows, sections, or tables', () => {
        const ov = getKindOverview('discovery.k8s.io', 'EndpointSlice');
        const sliceObj: KubeObject = {
          metadata: { name: 'slice', namespace: 'default' },
          addressType: 'IPv4',
          endpoints: [{ addresses: ['10.0.0.1'], conditions: { ready: true } }],
          ports: [{ name: 'http', port: 80 }]
        };
        const sections = ov.summarize(sliceObj, mockCtx);
        for (const s of sections) {
          expect(s.mapEdit).toBeUndefined();
          expect(s.table?.edit).toBeUndefined();
          for (const r of s.rows) expect(r.edit).toBeUndefined();
        }
      });
    });

    // 4. Ingress
    describe('Ingress editable descriptors', () => {
      const ov = getKindOverview('networking.k8s.io', 'Ingress');
      const sample: KubeObject = {
        metadata: {
          name: 'my-ingress',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          ingressClassName: 'nginx',
          rules: [
            {
              host: 'example.com',
              http: {
                paths: [
                  {
                    path: '/api',
                    pathType: 'Prefix',
                    backend: { service: { name: 'api-svc', port: { number: 8080 } } }
                  }
                ]
              }
            }
          ],
          tls: [{ hosts: ['example.com'], secretName: 'example-tls' }]
        },
        status: { loadBalancer: { ingress: [{ ip: '34.120.0.1' }] } }
      };

      it('asserts Ingress Class edit and valid path', () => {
        const sections = ov.summarize(sample, mockCtx);
        const ingressClassRow = sections[0].rows.find(r => r.label === 'Ingress Class');
        expect(ingressClassRow?.edit).toEqual({
          path: ['spec', 'ingressClassName'],
          control: { type: 'string' },
          clearable: true
        });
        expect(valueAtPath(sample, ingressClassRow!.edit!.path)).toBe('nginx');
      });

      it('asserts derived rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const label of [
          'Created',
          'Name',
          'Namespace',
          'Default Backend',
          'Ports',
          'Load Balancers'
        ]) {
          const row = sections[0].rows.find(r => r.label === label);
          if (row) expect(row.edit).toBeUndefined();
        }
      });

      it('asserts unset Ingress Class appears when absent and is replaced when present', () => {
        const emptyIngress: KubeObject = { metadata: { name: 'bare' }, spec: {} };
        const secEmpty = ov.summarize(emptyIngress, mockCtx);
        const unsetRowItem = secEmpty[0].rows.find(r => r.label === 'Ingress Class');
        expect(unsetRowItem?.edit?.unset).toBe(true);
        expect(unsetRowItem?.value).toBe('—');
      });

      it('asserts Rules table is read-only while TLS table is editable', () => {
        const sections = ov.summarize(sample, mockCtx);
        const rulesSec = sections.find(s => s.title === 'Rules');
        expect(rulesSec?.table?.edit).toBeUndefined();

        const tlsSec = sections.find(s => s.title === 'TLS');
        expect(tlsSec?.table?.edit).toEqual({
          path: ['spec', 'tls'],
          columns: [
            { field: ['hosts'], control: { type: 'stringList' } },
            { field: ['secretName'], control: { type: 'string' } }
          ],
          addable: true,
          removable: true
        });
      });
    });

    // 5. IngressClass
    describe('IngressClass editable descriptors', () => {
      const ov = getKindOverview('networking.k8s.io', 'IngressClass');
      const sample: KubeObject = {
        metadata: { name: 'nginx' },
        spec: { controller: 'k8s.io/ingress-nginx' }
      };

      it('asserts controller is locked with immutable reason', () => {
        const sections = ov.summarize(sample, mockCtx);
        const controllerRow = sections[0].rows.find(r => r.label === 'Controller');
        expect(controllerRow?.edit).toEqual({
          path: ['spec', 'controller'],
          control: { type: 'string' },
          lockedReason: "An IngressClass's controller is immutable"
        });
        expect(valueAtPath(sample, controllerRow!.edit!.path)).toBe('k8s.io/ingress-nginx');
      });

      it('asserts other rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const row of sections[0].rows) {
          if (row.label !== 'Controller') {
            expect(row.edit).toBeUndefined();
          }
        }
      });
    });

    // 6. NetworkPolicy
    describe('NetworkPolicy editable descriptors', () => {
      const ov = getKindOverview('networking.k8s.io', 'NetworkPolicy');
      const sample: KubeObject = {
        metadata: { name: 'np-web', namespace: 'default' },
        spec: {
          podSelector: { matchLabels: { role: 'frontend' } },
          policyTypes: ['Ingress', 'Egress'],
          ingress: [{ ports: [{ port: 80, protocol: 'TCP' }] }],
          egress: [{ ports: [{ port: 5432, protocol: 'TCP' }] }]
        }
      };

      it('asserts podSelector is mapEdit and rules/policyTypes are read-only', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].mapEdit).toBeUndefined();

        const selSec = sections.find(s => s.title === 'Pod Selector');
        expect(selSec?.mapEdit).toEqual({
          path: ['spec', 'podSelector', 'matchLabels'],
          label: 'Pod Selector'
        });
        expect(selSec?.table).toBeUndefined();

        for (const row of sections[0].rows) {
          expect(row.edit).toBeUndefined();
        }
        for (const sec of sections.slice(1)) {
          expect(sec.table?.edit).toBeUndefined();
        }
      });
    });

    // 7. ConfigMap
    describe('ConfigMap editable descriptors', () => {
      const ov = getKindOverview('', 'ConfigMap');
      const sample: KubeObject = {
        metadata: { name: 'cm-app', namespace: 'default' },
        data: { 'app.properties': 'env=prod\nport=8080' },
        binaryData: { 'bin.dat': 'AQID' }
      };

      it('asserts Data section has mapEdit pointing at data and table for read-only view', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].mapEdit).toBeUndefined();
        const dataSec = sections.find(s => s.title === 'Data');
        expect(dataSec?.mapEdit).toEqual({ path: ['data'], label: 'Data' });
        expect(dataSec?.table).toBeDefined();
        expect(dataSec?.table?.headers).toEqual(['Key', 'Value']);
      });

      it('asserts rows and binaryData are read-only', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const row of sections[0].rows) expect(row.edit).toBeUndefined();
        const binSec = sections.find(s => s.title === 'Binary Data');
        expect(binSec?.mapEdit).toBeUndefined();
        expect(binSec?.table?.edit).toBeUndefined();
      });

      it('asserts immutable ConfigMap omits mapEdit and displays Immutable row read-only', () => {
        const immObj: KubeObject = {
          metadata: { name: 'cm-imm' },
          immutable: true,
          data: { key: 'val' }
        };
        const sections = ov.summarize(immObj, mockCtx);
        const immRow = sections[0].rows.find(r => r.label === 'Immutable');
        expect(immRow?.value).toBe('true');
        expect(immRow?.edit).toBeUndefined();

        const dataSec = sections.find(s => s.title === 'Data');
        expect(dataSec?.mapEdit).toBeUndefined();
      });
    });

    // 8. Secret
    describe('Secret editable descriptors', () => {
      const ov = getKindOverview('', 'Secret');
      it('asserts absolutely NO row, section, or table in Secret overview has edit or mapEdit', () => {
        const secretObj: KubeObject = {
          metadata: { name: 'my-sec', namespace: 'default' },
          immutable: true,
          data: { token: 'c2VjcmV0' }
        };
        const sections = ov.summarize(secretObj, mockCtx);
        for (const sec of sections) {
          expect(sec.mapEdit).toBeUndefined();
          expect(sec.table?.edit).toBeUndefined();
          for (const row of sec.rows) {
            expect(row.edit).toBeUndefined();
          }
        }
      });
    });

    // 9. ResourceQuota
    describe('ResourceQuota editable descriptors', () => {
      const ov = getKindOverview('', 'ResourceQuota');
      const sample: KubeObject = {
        metadata: { name: 'quota', namespace: 'default' },
        spec: {
          hard: { cpu: '10', memory: '20Gi' },
          scopes: ['NotTerminating']
        },
        status: { used: { cpu: '2', memory: '5Gi' } }
      };

      it('keeps Scopes, Used and % read-only, and lets only the Hard column of a limit be edited', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].mapEdit).toBeUndefined();
        const quotasSec = sections.find(s => s.title === 'Quotas');
        expect(quotasSec?.mapEdit).toBeUndefined();
        expect(quotasSec?.table).toBeDefined();
        expect(quotasSec?.table?.edit).toBeUndefined();

        // One entry per line, one per column: only Hard (column 2) has a control, at spec.hard.<resource>.
        const cells = quotasSec?.table?.cellEdits ?? [];
        expect(cells).toHaveLength(2);
        expect(cells[0]).toEqual([
          undefined,
          undefined,
          { path: ['spec', 'hard', 'cpu'], control: { type: 'quantity' } },
          undefined
        ]);
        expect(cells[1]?.[2]?.path).toEqual(['spec', 'hard', 'memory']);
        expect(cells.every(line => !line[0] && !line[1] && !line[3])).toBe(true);

        const scopesRow = sections[0].rows.find(r => r.label === 'Scopes');
        expect(scopesRow?.edit).toBeUndefined();
      });

      it('has nothing to edit for a resource only the status names', () => {
        const sections = ov.summarize(
          { ...sample, status: { hard: { pods: '10' }, used: { pods: '3' } } },
          mockCtx
        );
        const cells = sections.find(s => s.title === 'Quotas')?.table?.cellEdits ?? [];
        // cpu and memory come from spec.hard; pods only from the status.
        expect(cells.map(line => line[2]?.path.at(-1))).toEqual(['cpu', 'memory', undefined]);
      });
    });

    // 10. LimitRange
    describe('LimitRange editable descriptors', () => {
      const ov = getKindOverview('', 'LimitRange');
      it('asserts LimitRange is strictly read-only', () => {
        const limitObj: KubeObject = {
          metadata: { name: 'limits' },
          spec: { limits: [{ type: 'Container', max: { cpu: '2' }, min: { cpu: '100m' } }] }
        };
        const sections = ov.summarize(limitObj, mockCtx);
        for (const s of sections) {
          expect(s.mapEdit).toBeUndefined();
          expect(s.table?.edit).toBeUndefined();
          for (const r of s.rows) expect(r.edit).toBeUndefined();
        }
      });
    });

    // 11. HorizontalPodAutoscaler
    describe('HorizontalPodAutoscaler editable descriptors', () => {
      const ov = getKindOverview('autoscaling', 'HorizontalPodAutoscaler');
      const sample: KubeObject = {
        metadata: {
          name: 'my-hpa',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          scaleTargetRef: { kind: 'Deployment', name: 'web' },
          minReplicas: 2,
          maxReplicas: 10,
          metrics: [
            {
              type: 'Resource',
              resource: {
                name: 'cpu',
                target: { type: 'Utilization', averageUtilization: 80 }
              }
            }
          ]
        },
        status: {
          currentReplicas: 3,
          desiredReplicas: 3,
          currentMetrics: [
            { type: 'Resource', resource: { name: 'cpu', current: { averageUtilization: 50 } } }
          ]
        }
      };

      it('asserts scaleTargetRef is locked, minReplicas and maxReplicas are editable ints', () => {
        const sections = ov.summarize(sample, mockCtx);
        const refRow = sections[0].rows.find(r => r.label === 'Reference');
        expect(refRow?.edit).toEqual({
          path: ['spec', 'scaleTargetRef'],
          control: { type: 'string' },
          lockedReason: "An HPA's scaleTargetRef cannot be changed after creation"
        });
        expect(valueAtPath(sample, refRow!.edit!.path)).toEqual({
          kind: 'Deployment',
          name: 'web'
        });

        const minRow = sections[0].rows.find(r => r.label === 'Min Pods');
        expect(minRow?.edit).toEqual({
          path: ['spec', 'minReplicas'],
          control: { type: 'int', min: 1 },
          clearable: true
        });
        expect(valueAtPath(sample, minRow!.edit!.path)).toBe(2);

        const maxRow = sections[0].rows.find(r => r.label === 'Max Pods');
        expect(maxRow?.edit).toEqual({
          path: ['spec', 'maxReplicas'],
          control: { type: 'int', min: 1 }
        });
        expect(valueAtPath(sample, maxRow!.edit!.path)).toBe(10);
      });

      it('asserts Replicas and Status status rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const label of ['Replicas', 'Status']) {
          const row = sections[0].rows.find(r => r.label === label);
          expect(row?.edit).toBeUndefined();
        }
      });

      it('asserts metrics table target column is editable', () => {
        const sections = ov.summarize(sample, mockCtx);
        const metricsSec = sections.find(s => s.title === 'Configured Metrics');
        expect(metricsSec?.table?.edit).toEqual({
          path: ['spec', 'metrics'],
          lockedWhenItemHas: ['pods', 'external', 'object', 'containerResource'],
          columns: [
            undefined,
            undefined,
            undefined,
            {
              field: ['resource', 'target', 'averageUtilization'],
              control: { type: 'int', min: 1, max: 100 }
            }
          ]
        });
      });
    });

    // 12. PodDisruptionBudget
    describe('PodDisruptionBudget editable descriptors', () => {
      const ov = getKindOverview('policy', 'PodDisruptionBudget');
      const sample: KubeObject = {
        metadata: { name: 'my-pdb', namespace: 'default' },
        spec: {
          minAvailable: '50%',
          selector: { matchLabels: { app: 'web' } }
        },
        status: {
          currentHealthy: 3,
          desiredHealthy: 2,
          disruptionsAllowed: 1,
          expectedPods: 4
        }
      };

      it('asserts section mapEdit and minAvailable intOrPercent edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].mapEdit).toBeUndefined();

        const selSec = sections.find(s => s.title === 'Selector');
        expect(selSec?.mapEdit).toEqual({
          path: ['spec', 'selector', 'matchLabels'],
          label: 'Selector'
        });
        expect(selSec?.table).toBeUndefined();

        const minRow = sections[0].rows.find(r => r.label === 'Min Available');
        expect(minRow?.edit).toEqual({
          path: ['spec', 'minAvailable'],
          control: { type: 'intOrPercent' },
          clearable: true
        });
        expect(valueAtPath(sample, minRow!.edit!.path)).toBe('50%');
      });

      it('asserts Max Unavailable is unsetRow when absent and normal when present', () => {
        const sections = ov.summarize(sample, mockCtx);
        const maxRowUnset = sections[0].rows.find(r => r.label === 'Max Unavailable');
        expect(maxRowUnset?.edit?.unset).toBe(true);
        // A budget field that is not set prints N/A.
        expect(maxRowUnset?.value).toBe('N/A');

        const withMax: KubeObject = {
          metadata: { name: 'pdb' },
          spec: { maxUnavailable: '20%' }
        };
        const secWithMax = ov.summarize(withMax, mockCtx);
        const maxRowSet = secWithMax[0].rows.find(r => r.label === 'Max Unavailable');
        expect(maxRowSet?.edit?.unset).toBeUndefined();
        expect(maxRowSet?.value).toBe('20%');
        expect(valueAtPath(withMax, maxRowSet!.edit!.path)).toBe('20%');
      });

      it('asserts unhealthyPodEvictionPolicy is editable enum when set', () => {
        const withPolicy: KubeObject = {
          metadata: { name: 'pdb' },
          spec: { unhealthyPodEvictionPolicy: 'AlwaysAllow' }
        };
        const sec = ov.summarize(withPolicy, mockCtx);
        const polRow = sec[0].rows.find(r => r.label === 'Unhealthy Pod Eviction Policy');
        expect(polRow?.edit).toEqual({
          path: ['spec', 'unhealthyPodEvictionPolicy'],
          control: { type: 'enum', options: ['IfHealthyBudget', 'AlwaysAllow'] },
          clearable: true
        });
      });

      it('asserts status rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const label of [
          'Current Healthy',
          'Desired Healthy',
          'Disruptions Allowed',
          'Total Expected Pods'
        ]) {
          const row = sections[0].rows.find(r => r.label === label);
          expect(row?.edit).toBeUndefined();
        }
      });
    });

    // 13. PriorityClass
    describe('PriorityClass editable descriptors', () => {
      const ov = getKindOverview('scheduling.k8s.io', 'PriorityClass');
      const sample: KubeObject = {
        metadata: { name: 'high-priority' },
        value: 1000000,
        globalDefault: true,
        preemptionPolicy: 'PreemptLowerPriority',
        description: 'Critical system pods'
      };

      it('asserts value and preemptionPolicy are locked; globalDefault and description editable', () => {
        const sections = ov.summarize(sample, mockCtx);
        const valRow = sections[0].rows.find(r => r.label === 'Value');
        expect(valRow?.edit).toEqual({
          path: ['value'],
          control: { type: 'int' },
          lockedReason: "A PriorityClass's value cannot be changed after creation"
        });
        expect(valueAtPath(sample, valRow!.edit!.path)).toBe(1000000);

        const defRow = sections[0].rows.find(r => r.label === 'Global Default');
        expect(defRow?.edit).toEqual({ path: ['globalDefault'], control: { type: 'bool' } });
        expect(valueAtPath(sample, defRow!.edit!.path)).toBe(true);

        const preRow = sections[0].rows.find(r => r.label === 'Preemption Policy');
        expect(preRow?.edit).toEqual({
          path: ['preemptionPolicy'],
          control: { type: 'enum', options: ['PreemptLowerPriority', 'Never'] },
          lockedReason: "A PriorityClass's preemptionPolicy cannot be changed after creation"
        });
        expect(valueAtPath(sample, preRow!.edit!.path)).toBe('PreemptLowerPriority');

        const descRow = sections[0].rows.find(r => r.label === 'Description');
        expect(descRow?.edit).toEqual({
          path: ['description'],
          control: { type: 'string' },
          clearable: true
        });
        expect(valueAtPath(sample, descRow!.edit!.path)).toBe('Critical system pods');
      });

      it('asserts unset description appears when absent', () => {
        const noDesc: KubeObject = { metadata: { name: 'p' }, value: 100 };
        const sec = ov.summarize(noDesc, mockCtx);
        const descRow = sec[0].rows.find(r => r.label === 'Description');
        expect(descRow?.edit?.unset).toBe(true);
        expect(descRow?.value).toBe('—');
      });
    });

    // 14. RuntimeClass
    describe('RuntimeClass editable descriptors', () => {
      const ov = getKindOverview('node.k8s.io', 'RuntimeClass');
      const sample: KubeObject = {
        metadata: { name: 'kata' },
        handler: 'kata-qemu',
        overhead: { podFixed: { cpu: '100m', memory: '128Mi' } },
        scheduling: {
          nodeSelector: { 'kubernetes.io/arch': 'amd64' },
          tolerations: [{ key: 'kata', operator: 'Exists' }]
        }
      };

      it('asserts handler, overhead, and nodeSelector are locked immutable', () => {
        const sections = ov.summarize(sample, mockCtx);
        const handlerRow = sections[0].rows.find(r => r.label === 'Handler');
        expect(handlerRow?.edit?.lockedReason).toBe("A RuntimeClass's handler is immutable");
        expect(valueAtPath(sample, handlerRow!.edit!.path)).toBe('kata-qemu');

        const overheadRow = sections[0].rows.find(r => r.label === 'Overhead');
        expect(overheadRow?.edit?.lockedReason).toBe("A RuntimeClass's overhead is immutable");
        expect(valueAtPath(sample, overheadRow!.edit!.path)).toEqual({
          cpu: '100m',
          memory: '128Mi'
        });

        const nodeRow = sections[0].rows.find(r => r.label === 'Node Selector');
        expect(nodeRow?.edit?.lockedReason).toBe("A RuntimeClass's nodeSelector is immutable");
        expect(valueAtPath(sample, nodeRow!.edit!.path)).toEqual({ 'kubernetes.io/arch': 'amd64' });
      });

      it('asserts tolerations table and derived rows have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        expect(sections[0].rows.find(r => r.label === 'Tolerations')?.edit).toBeUndefined();
        expect(sections[1].table?.edit).toBeUndefined();
      });
    });

    // 15. Lease
    describe('Lease editable descriptors', () => {
      const ov = getKindOverview('coordination.k8s.io', 'Lease');
      const sample: KubeObject = {
        metadata: { name: 'node-1', namespace: 'kube-node-lease' },
        spec: {
          holderIdentity: 'node-1',
          leaseDurationSeconds: 40,
          renewTime: '2026-01-01T00:09:50Z',
          acquireTime: '2026-01-01T00:00:00Z',
          leaseTransitions: 0
        }
      };

      it('asserts holderIdentity string and leaseDurationSeconds int edits', () => {
        const sections = ov.summarize(sample, mockCtx);
        const holderRow = sections[0].rows.find(r => r.label === 'Holder Identity');
        expect(holderRow?.edit).toEqual({
          path: ['spec', 'holderIdentity'],
          control: { type: 'string' },
          clearable: true
        });
        expect(valueAtPath(sample, holderRow!.edit!.path)).toBe('node-1');

        const durationRow = sections[0].rows.find(r => r.label === 'Lease Duration Seconds');
        expect(durationRow?.edit).toEqual({
          path: ['spec', 'leaseDurationSeconds'],
          control: { type: 'int', min: 1 }
        });
        expect(valueAtPath(sample, durationRow!.edit!.path)).toBe(40);
      });

      it('asserts status fields have no edit', () => {
        const sections = ov.summarize(sample, mockCtx);
        for (const label of ['Renew Time', 'Acquire Time', 'Transitions']) {
          const row = sections[0].rows.find(r => r.label === label);
          if (row) expect(row.edit).toBeUndefined();
        }
      });

      it('asserts unset rows appear when absent', () => {
        const emptyLease: KubeObject = { metadata: { name: 'bare' }, spec: {} };
        const sec = ov.summarize(emptyLease, mockCtx);
        const holderRow = sec[0].rows.find(r => r.label === 'Holder Identity');
        expect(holderRow?.edit?.unset).toBe(true);
        const durRow = sec[0].rows.find(r => r.label === 'Lease Duration Seconds');
        expect(durRow?.edit?.unset).toBe(true);
      });
    });

    // 16 & 17. Webhooks
    describe('Mutating and Validating Webhook Configurations (read-only YAML)', () => {
      it('asserts MutatingWebhookConfiguration has no edits on any row, section, or table', () => {
        const ov = getKindOverview('admissionregistration.k8s.io', 'MutatingWebhookConfiguration');
        const sample: KubeObject = {
          metadata: { name: 'mutating' },
          webhooks: [{ name: 'm.example.com', clientConfig: { url: 'https://example.com' } }]
        };
        const sections = ov.summarize(sample, mockCtx);
        for (const s of sections) {
          expect(s.mapEdit).toBeUndefined();
          expect(s.table?.edit).toBeUndefined();
          for (const r of s.rows) expect(r.edit).toBeUndefined();
        }
      });

      it('asserts ValidatingWebhookConfiguration has no edits on any row, section, or table', () => {
        const ov = getKindOverview(
          'admissionregistration.k8s.io',
          'ValidatingWebhookConfiguration'
        );
        const sample: KubeObject = {
          metadata: { name: 'validating' },
          webhooks: [{ name: 'v.example.com', clientConfig: { url: 'https://example.com' } }]
        };
        const sections = ov.summarize(sample, mockCtx);
        for (const s of sections) {
          expect(s.mapEdit).toBeUndefined();
          expect(s.table?.edit).toBeUndefined();
          for (const r of s.rows) expect(r.edit).toBeUndefined();
        }
      });
    });
  });

  // ── Generic Invariant Test ──────────────────────────────────────────────────
  describe('Generic overview invariant over every group', () => {
    const allGroups: Array<{ name: string; overviews: KindOverview[] }> = [
      { name: 'workloads', overviews: WORKLOAD_OVERVIEWS },
      { name: 'networkConfig', overviews: NETWORK_CONFIG_OVERVIEWS },
      { name: 'storageAccessCluster', overviews: STORAGE_ACCESS_CLUSTER_OVERVIEWS }
    ];

    const fixtures: Record<string, KubeObject> = {
      // Workloads
      Pod: {
        metadata: { name: 'p' },
        spec: { nodeSelector: { disk: 'ssd' }, containers: [{ name: 'c' }] }
      },
      Deployment: {
        metadata: { name: 'd' },
        spec: { template: { spec: { nodeSelector: { env: 'prod' } } } }
      },
      StatefulSet: {
        metadata: { name: 's' },
        spec: { template: { spec: { nodeSelector: { env: 'prod' } } } }
      },
      DaemonSet: {
        metadata: { name: 'ds' },
        spec: { template: { spec: { nodeSelector: { env: 'prod' } } } }
      },
      ReplicaSet: {
        metadata: { name: 'rs' },
        spec: { template: { spec: { nodeSelector: { env: 'prod' } } } }
      },
      Job: {
        metadata: { name: 'j' },
        spec: { template: { spec: { nodeSelector: { env: 'prod' } } } }
      },
      CronJob: {
        metadata: { name: 'cj' },
        spec: {
          jobTemplate: { spec: { template: { spec: { nodeSelector: { env: 'prod' } } } } }
        }
      },
      // Network & Config
      Service: {
        metadata: { name: 's' },
        spec: { selector: { app: 'web' }, ports: [{ port: 80 }] }
      },
      Endpoints: {
        metadata: { name: 'ep' },
        subsets: [{ addresses: [{ ip: '1.2.3.4' }], ports: [{ port: 80 }] }]
      },
      EndpointSlice: { metadata: { name: 'es' }, endpoints: [{ addresses: ['1.2.3.4'] }] },
      Ingress: { metadata: { name: 'ing' }, spec: { rules: [{ host: 'ex.com' }] } },
      IngressClass: { metadata: { name: 'ic' }, spec: { controller: 'k8s.io/ing' } },
      NetworkPolicy: {
        metadata: { name: 'np' },
        spec: { podSelector: { matchLabels: { app: 'db' } } }
      },
      ConfigMap: { metadata: { name: 'cm' }, data: { key: 'val' } },
      Secret: { metadata: { name: 'sec' }, data: { k: 'dmFs' } },
      ResourceQuota: { metadata: { name: 'rq' }, spec: { hard: { cpu: '4' } } },
      LimitRange: { metadata: { name: 'lr' }, spec: { limits: [{ type: 'Container' }] } },
      HorizontalPodAutoscaler: {
        metadata: { name: 'hpa' },
        spec: { scaleTargetRef: { kind: 'Deployment', name: 'd' } }
      },
      PodDisruptionBudget: {
        metadata: { name: 'pdb' },
        spec: { selector: { matchLabels: { app: 'web' } } }
      },
      PriorityClass: { metadata: { name: 'pc' }, value: 1000 },
      RuntimeClass: { metadata: { name: 'rc' }, handler: 'runc' },
      Lease: { metadata: { name: 'lease' }, spec: { holderIdentity: 'h1' } },
      MutatingWebhookConfiguration: {
        metadata: { name: 'mwc' },
        webhooks: [{ name: 'm' }]
      },
      ValidatingWebhookConfiguration: {
        metadata: { name: 'vwc' },
        webhooks: [{ name: 'v' }]
      },
      // Storage, Access & Cluster
      PersistentVolumeClaim: {
        metadata: { name: 'pvc' },
        spec: { accessModes: ['ReadWriteOnce'] }
      },
      PersistentVolume: { metadata: { name: 'pv' }, spec: { capacity: { storage: '10Gi' } } },
      StorageClass: { metadata: { name: 'sc' }, provisioner: 'k8s.io/csi' },
      Node: {
        metadata: { name: 'node-1' },
        status: { nodeInfo: { kubeletVersion: 'v1.30' } }
      },
      Namespace: { metadata: { name: 'ns-1' } },
      Event: { metadata: { name: 'ev-1' }, reason: 'Started' },
      ServiceAccount: { metadata: { name: 'sa-1' } },
      Role: {
        metadata: { name: 'role-1' },
        rules: [{ verbs: ['get'], resources: ['pods'] }]
      },
      RoleBinding: { metadata: { name: 'rb-1' }, roleRef: { kind: 'Role', name: 'role-1' } },
      ClusterRole: {
        metadata: { name: 'cr-1' },
        rules: [{ verbs: ['get'], resources: ['nodes'] }]
      },
      ClusterRoleBinding: {
        metadata: { name: 'crb-1' },
        roleRef: { kind: 'ClusterRole', name: 'cr-1' }
      },
      CustomResourceDefinition: {
        metadata: { name: 'crds.ex.com' },
        spec: { group: 'ex.com', names: { kind: 'Crd' } }
      }
    };

    it('ensures a section with mapEdit has a title; the first section never has mapEdit', () => {
      for (const group of allGroups) {
        for (const ov of group.overviews) {
          const testObjects: KubeObject[] = [
            {},
            fixtures[ov.kind] ?? { metadata: { name: 'test' } }
          ];
          for (const obj of testObjects) {
            const sections = ov.summarize(obj, mockCtx);
            if (sections.length > 0) {
              expect(
                sections[0].mapEdit,
                `${group.name}/${ov.kind} first section must not have mapEdit`
              ).toBeUndefined();
            }
            for (let i = 0; i < sections.length; i++) {
              const sec = sections[i];
              if (sec.mapEdit) {
                expect(
                  sec.title,
                  `${group.name}/${ov.kind} section[${i}] with mapEdit must have a title`
                ).toBeTruthy();
              }
            }
          }
        }
      }
    });
  });
});
