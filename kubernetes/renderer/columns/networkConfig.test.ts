import { describe, expect, it } from 'vitest';
import { NETWORK_CONFIG_COLUMNS } from './networkConfig';
import type { ColumnContext, KubeKindColumns, KubeObject } from './types';

function getKindColumns(group: string, resource: string): KubeKindColumns {
  const spec = NETWORK_CONFIG_COLUMNS.find(c => c.group === group && c.resource === resource);
  if (!spec) throw new Error(`Missing spec for ${group}/${resource}`);
  return spec;
}

const mockCtx: ColumnContext = { now: 1767225600000 };

describe('NETWORK_CONFIG_COLUMNS', () => {
  it('defines all 17 kinds', () => {
    expect(NETWORK_CONFIG_COLUMNS).toHaveLength(17);
  });

  // 1. Service
  describe('Service', () => {
    const spec = getKindColumns('', 'services');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Type',
        'Cluster IP',
        'Ports',
        'External IP',
        'Selector',
        'Age',
        'Status'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-service',
          namespace: 'prod',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          type: 'LoadBalancer',
          clusterIP: '10.96.0.1',
          ports: [
            { port: 80, nodePort: 30080, protocol: 'TCP' },
            { port: 443, targetPort: 8443, protocol: 'TCP' }
          ],
          selector: { app: 'web', env: 'prod' }
        },
        status: {
          loadBalancer: {
            ingress: [{ ip: '34.120.50.1' }]
          }
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'my-service',
        'prod',
        'LoadBalancer',
        '10.96.0.1',
        '80:30080/TCP, 443:8443/TCP',
        '34.120.50.1',
        'app=web, env=prod',
        '2026-01-01T00:00:00Z',
        'Active'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', 'ClusterIP', '—', '', '—', '—', null, 'Active']);
    });
  });

  // 2. Endpoints
  describe('Endpoints', () => {
    const spec = getKindColumns('', 'endpoints');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Endpoints', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-service',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        subsets: [
          {
            addresses: [{ ip: '10.244.0.5' }, { ip: '10.244.0.6' }],
            ports: [{ port: 8080 }]
          }
        ]
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'my-service',
        'default',
        '10.244.0.5:8080, 10.244.0.6:8080',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', null]);
    });
  });

  // 3. EndpointSlice
  describe('EndpointSlice', () => {
    const spec = getKindColumns('discovery.k8s.io', 'endpointslices');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Address Type',
        'Endpoints',
        'Ports',
        'Age'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'my-slice',
          namespace: 'kube-system',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        addressType: 'IPv4',
        endpoints: [{ addresses: ['10.244.1.10', '10.244.1.11'] }],
        ports: [{ port: 53, protocol: 'UDP' }]
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'my-slice',
        'kube-system',
        'IPv4',
        '10.244.1.10:53, 10.244.1.11:53',
        '53/UDP',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', 'IPv4', '—', '—', null]);
    });
  });

  // 4. Ingress
  describe('Ingress', () => {
    const spec = getKindColumns('networking.k8s.io', 'ingresses');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'LoadBalancers',
        'Rules',
        'Age'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-ingress',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          rules: [
            {
              host: 'app.example.com',
              http: {
                paths: [
                  {
                    path: '/api',
                    backend: {
                      service: { name: 'api-service', port: { number: 8080 } }
                    }
                  }
                ]
              }
            }
          ]
        },
        status: {
          loadBalancer: {
            ingress: [{ hostname: 'lb.example.com' }]
          }
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'web-ingress',
        'default',
        'lb.example.com',
        'http://app.example.com/api → api-service:8080',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles defaultBackend when no rules present', () => {
      const obj: KubeObject = {
        metadata: { name: 'fallback-ingress' },
        spec: {
          defaultBackend: {
            service: { name: 'fallback-svc', port: { number: 80 } }
          }
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['fallback-ingress', '', '—', 'http://*/* → fallback-svc:80', null]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', '—', null]);
    });
  });

  // 5. IngressClass
  describe('IngressClass', () => {
    const spec = getKindColumns('networking.k8s.io', 'ingressclasses');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Controller',
        'API Group',
        'Scope',
        'Kind',
        'Age'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'nginx-class',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          controller: 'k8s.io/ingress-nginx',
          parameters: {
            apiGroup: 'k8s.nginx.org',
            scope: 'Cluster',
            kind: 'NginxIngressParameters'
          }
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'nginx-class',
        '—',
        'k8s.io/ingress-nginx',
        'k8s.nginx.org',
        'Cluster',
        'NginxIngressParameters',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '—', '—', '—', '—', '—', null]);
    });
  });

  // 6. NetworkPolicy
  describe('NetworkPolicy', () => {
    const spec = getKindColumns('networking.k8s.io', 'networkpolicies');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Policy Types', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'isolate-web',
          namespace: 'prod',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          policyTypes: ['Ingress', 'Egress']
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['isolate-web', 'prod', 'Ingress, Egress', '2026-01-01T00:00:00Z']);
    });

    it('defaults Policy Types to Ingress if empty', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', 'Ingress', null]);
    });
  });

  // 7. ConfigMap
  describe('ConfigMap', () => {
    const spec = getKindColumns('', 'configmaps');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Keys', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'app-config',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        data: {
          'app.env': 'production',
          'config.json': '{}'
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'app-config',
        'default',
        'app.env, config.json',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', null]);
    });
  });

  // 8. Secret
  describe('Secret', () => {
    const spec = getKindColumns('', 'secrets');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Labels',
        'Keys',
        'Type',
        'Age'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'db-secret',
          namespace: 'backend',
          labels: { app: 'postgres', tier: 'db' },
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        type: 'Opaque',
        data: {
          username: 'YWRtaW4=',
          password: 'c2VjcmV0'
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'db-secret',
        'backend',
        'app=postgres, tier=db',
        'username, password',
        'Opaque',
        '2026-01-01T00:00:00Z'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', '—', 'Opaque', null]);
    });
  });

  // 9. ResourceQuota
  describe('ResourceQuota', () => {
    const spec = getKindColumns('', 'resourcequotas');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'compute-quota',
          namespace: 'team-a',
          creationTimestamp: '2026-01-01T00:00:00Z'
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['compute-quota', 'team-a', '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', null]);
    });
  });

  // 10. LimitRange
  describe('LimitRange', () => {
    const spec = getKindColumns('', 'limitranges');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'mem-limits',
          namespace: 'team-a',
          creationTimestamp: '2026-01-01T00:00:00Z'
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['mem-limits', 'team-a', '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', null]);
    });
  });

  // 11. HorizontalPodAutoscaler
  describe('HorizontalPodAutoscaler', () => {
    const spec = getKindColumns('autoscaling', 'horizontalpodautoscalers');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Metrics',
        'Min Pods',
        'Max Pods',
        'Replicas',
        'Age',
        'Status'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-hpa',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          minReplicas: 2,
          maxReplicas: 10,
          targetCPUUtilizationPercentage: 80
        },
        status: {
          currentReplicas: 3,
          currentCPUUtilizationPercentage: 45,
          conditions: [{ type: 'AbleToScale', status: 'True' }]
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual([
        'web-hpa',
        'default',
        '45% / 80%',
        2,
        10,
        3,
        '2026-01-01T00:00:00Z',
        'AbleToScale'
      ]);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', 1, 1, 0, null, '—']);
    });
  });

  // 12. PodDisruptionBudget
  describe('PodDisruptionBudget', () => {
    const spec = getKindColumns('policy', 'poddisruptionbudgets');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual([
        'Name',
        'Namespace',
        'Min Available',
        'Max Unavailable',
        'Current Healthy',
        'Desired Healthy',
        'Age'
      ]);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'web-pdb',
          namespace: 'default',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          minAvailable: 1
        },
        status: {
          currentHealthy: 3,
          desiredHealthy: 2
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['web-pdb', 'default', '1', 'N/A', 3, 2, '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', 'N/A', 'N/A', 0, 0, null]);
    });
  });

  // 13. PriorityClass
  describe('PriorityClass', () => {
    const spec = getKindColumns('scheduling.k8s.io', 'priorityclasses');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Value', 'Global Default', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'system-critical',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        value: 1000000,
        globalDefault: true
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['system-critical', 1000000, 'true', '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', 0, 'false', null]);
    });
  });

  // 14. RuntimeClass
  describe('RuntimeClass', () => {
    const spec = getKindColumns('node.k8s.io', 'runtimeclasses');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Handler', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'gvisor',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        handler: 'runsc'
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['gvisor', 'runsc', '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', null]);
    });
  });

  // 15. Lease
  describe('Lease', () => {
    const spec = getKindColumns('coordination.k8s.io', 'leases');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Namespace', 'Holder', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'node-1',
          namespace: 'kube-node-lease',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        spec: {
          holderIdentity: 'node-1'
        }
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['node-1', 'kube-node-lease', 'node-1', '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', '', '—', null]);
    });
  });

  // 16. MutatingWebhookConfiguration
  describe('MutatingWebhookConfiguration', () => {
    const spec = getKindColumns('admissionregistration.k8s.io', 'mutatingwebhookconfigurations');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Webhooks', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'linkerd-proxy-injector',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        webhooks: [{ name: 'linkerd-injector.linkerd.io' }]
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['linkerd-proxy-injector', 1, '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', 0, null]);
    });
  });

  // 17. ValidatingWebhookConfiguration
  describe('ValidatingWebhookConfiguration', () => {
    const spec = getKindColumns('admissionregistration.k8s.io', 'validatingwebhookconfigurations');

    it('matches exact benPocket headers and order', () => {
      expect(spec.columns.map(c => c.header)).toEqual(['Name', 'Webhooks', 'Age']);
    });

    it('computes values for a realistic object', () => {
      const obj: KubeObject = {
        metadata: {
          name: 'cert-manager-webhook',
          creationTimestamp: '2026-01-01T00:00:00Z'
        },
        webhooks: [{ name: 'webhook.cert-manager.io' }, { name: 'webhook2.cert-manager.io' }]
      };

      const row = spec.columns.map(c => c.value(obj, mockCtx));
      expect(row).toEqual(['cert-manager-webhook', 2, '2026-01-01T00:00:00Z']);
    });

    it('handles sparse/empty object safely', () => {
      const row = spec.columns.map(c => c.value({}, mockCtx));
      expect(row).toEqual(['', 0, null]);
    });
  });
});
