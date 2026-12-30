import {
  formatHpaStatusText,
  formatIngressLoadBalancers,
  formatSelector,
  formatServiceExternalIps,
  str
} from '../columns/networkConfig.helpers';
import { isRecord } from '@shared/utils/guards';
import type { KubeLinkTarget } from '../columns/types';
import {
  editBool,
  editEnum,
  editInt,
  editIntOrPercent,
  editLocked,
  editQuantity,
  editString,
  unsetRow
} from './editHelpers';
import {
  base64Bytes,
  extractHpaMetrics,
  formatCreated,
  parseK8sQuantity,
  parseNetworkPolicyEgressPeers,
  parseNetworkPolicyPeers,
  parseNetworkPolicyPorts,
  parseWebhookSelector,
  sizeText,
  utf8Length
} from './networkConfig.helpers';
import type {
  KindOverview,
  OverviewContext,
  OverviewRow,
  OverviewSection,
  OverviewTable
} from './types';

/** What the worker leaves in place of a Secret value (`electron/kube/client/redact.ts`): its size is unknown here. */
const REDACTED = '<redacted>';

function summarizeWebhookConfig(
  obj: Record<string, unknown>,
  ctx: OverviewContext,
  defaultApiVersion: string
): OverviewSection[] {
  const metadata = isRecord(obj.metadata) ? obj.metadata : {};
  const webhooks = Array.isArray(obj.webhooks) ? obj.webhooks.filter(isRecord) : [];
  const apiVersion = str(obj.apiVersion) || defaultApiVersion;

  const rows: OverviewRow[] = [
    { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
    { label: 'Name', value: str(metadata.name) ?? '', mono: true },
    { label: 'Webhooks Count', value: String(webhooks.length) },
    { label: 'API Version', value: apiVersion }
  ];

  const sections: OverviewSection[] = [{ rows }];

  if (webhooks.length > 0) {
    const tableLines: string[][] = [];
    const tableLinks: Array<Array<KubeLinkTarget | undefined>> = [];

    webhooks.forEach(w => {
      const wName = str(w.name) ?? '—';
      const failurePolicy = str(w.failurePolicy) || 'Fail';
      const sideEffects = str(w.sideEffects) || 'Unknown';
      const timeout = `${w.timeoutSeconds !== undefined ? String(w.timeoutSeconds) : '10'}s`;
      const rules = Array.isArray(w.rules) ? w.rules.filter(isRecord) : [];

      const clientConfig = isRecord(w.clientConfig) ? w.clientConfig : {};
      let target = '—';
      let serviceLink: KubeLinkTarget | undefined;

      if (typeof clientConfig.url === 'string') {
        target = clientConfig.url;
      } else if (isRecord(clientConfig.service) && typeof clientConfig.service.name === 'string') {
        const svc = clientConfig.service;
        const svcName = clientConfig.service.name;
        const svcNs = typeof svc.namespace === 'string' ? svc.namespace : '';
        const path = typeof svc.path === 'string' ? svc.path : '';
        target = svcNs ? `${svcNs}/${svcName}${path}` : `${svcName}${path}`;
        serviceLink = { kind: 'Service', name: svcName, ...(svcNs ? { namespace: svcNs } : {}) };
      }

      tableLines.push([wName, failurePolicy, sideEffects, timeout, String(rules.length), target]);
      tableLinks.push([undefined, undefined, undefined, undefined, undefined, serviceLink]);
    });

    sections.push({
      title: 'Webhooks',
      rows: [],
      table: {
        headers: [
          'Name',
          'Failure Policy',
          'Side Effects',
          'Timeout',
          'Rules Count',
          'Client Config'
        ],
        kinds: ['text', 'text', 'text', 'text', 'number', 'link'],
        lines: tableLines,
        links: tableLinks
      }
    });

    // Per-webhook sections with rules
    webhooks.forEach(w => {
      const wName = str(w.name) ?? '—';
      const clientConfig = isRecord(w.clientConfig) ? w.clientConfig : {};
      let target = '—';
      let serviceLink: KubeLinkTarget | undefined;

      if (typeof clientConfig.url === 'string') {
        target = clientConfig.url;
      } else if (isRecord(clientConfig.service) && typeof clientConfig.service.name === 'string') {
        const svc = clientConfig.service;
        const svcName = clientConfig.service.name;
        const svcNs = typeof svc.namespace === 'string' ? svc.namespace : '';
        const path = typeof svc.path === 'string' ? svc.path : '';
        target = svcNs ? `${svcNs}/${svcName}${path}` : `${svcName}${path}`;
        serviceLink = { kind: 'Service', name: svcName, ...(svcNs ? { namespace: svcNs } : {}) };
      }

      const webhookRows: OverviewRow[] = [
        {
          label: 'Client Config',
          value: target,
          mono: true,
          link: serviceLink
        },
        { label: 'Match Policy', value: str(w.matchPolicy) || 'Equivalent' },
        { label: 'Failure Policy', value: str(w.failurePolicy) || 'Fail' },
        { label: 'Side Effects', value: str(w.sideEffects) || 'Unknown' },
        {
          label: 'Timeout Seconds',
          value: `${w.timeoutSeconds !== undefined ? String(w.timeoutSeconds) : '10'}s`
        },
        {
          label: 'Admission Review',
          value: Array.isArray(w.admissionReviewVersions)
            ? w.admissionReviewVersions.join(', ')
            : '—'
        }
      ];

      if (w.reinvocationPolicy !== undefined) {
        webhookRows.push({
          label: 'Reinvocation Policy',
          value: str(w.reinvocationPolicy) || '—'
        });
      }
      if (w.namespaceSelector !== undefined) {
        webhookRows.push({
          label: 'Namespace Selector',
          value: parseWebhookSelector(w.namespaceSelector)
        });
      }
      if (w.objectSelector !== undefined) {
        webhookRows.push({
          label: 'Object Selector',
          value: parseWebhookSelector(w.objectSelector)
        });
      }

      const rules = Array.isArray(w.rules) ? w.rules.filter(isRecord) : [];
      let ruleTable: OverviewTable | undefined;

      if (rules.length > 0) {
        const ruleLines = rules.map(r => {
          const ops = Array.isArray(r.operations) ? r.operations.join(', ') : '*';
          const apiGroups = Array.isArray(r.apiGroups) ? r.apiGroups.join(', ') : '*';
          const apiVersions = Array.isArray(r.apiVersions) ? r.apiVersions.join(', ') : '*';
          const resources = Array.isArray(r.resources) ? r.resources.join(', ') : '*';
          const scope = str(r.scope) || '*';
          return [ops, apiGroups, apiVersions, resources, scope];
        });

        ruleTable = {
          headers: ['Operations', 'API Groups', 'API Versions', 'Resources', 'Scope'],
          kinds: ['text', 'text', 'text', 'text', 'text'],
          lines: ruleLines
        };
      }

      sections.push({
        title: `Webhook: ${wName}`,
        group: wName,
        rows: webhookRows,
        table: ruleTable
      });
    });
  }

  return sections;
}

export const NETWORK_CONFIG_OVERVIEWS: KindOverview[] = [
  // 1. Service
  {
    group: '',
    kind: 'Service',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const status = isRecord(obj.status) ? obj.status : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      const selectorRows: OverviewRow[] = [];
      if (isRecord(spec.selector)) {
        for (const [k, v] of Object.entries(spec.selector)) {
          selectorRows.push({ label: k, value: String(v), mono: true });
        }
      }

      rows.push({
        label: 'Type',
        value: str(spec.type) ?? 'ClusterIP',
        edit: editEnum(['spec', 'type'], ['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'])
      });

      if (spec.type === 'ExternalName') {
        if (spec.externalName !== undefined) {
          rows.push({
            label: 'External Name',
            value: str(spec.externalName) || '—',
            mono: true,
            edit: editString(['spec', 'externalName'])
          });
        } else {
          rows.push(
            unsetRow(
              'External Name',
              editString(['spec', 'externalName'], { clearable: true }),
              true
            )
          );
        }
      }

      rows.push(
        {
          label: 'Session Affinity',
          value: str(spec.sessionAffinity) ?? 'None',
          edit: editEnum(['spec', 'sessionAffinity'], ['None', 'ClientIP'])
        },
        {
          label: 'Cluster IP',
          value: str(spec.clusterIP) || '—',
          mono: true,
          ...(spec.clusterIP !== undefined
            ? {
                edit: editLocked(
                  ['spec', 'clusterIP'],
                  { type: 'string' },
                  "A Service's clusterIP cannot be changed after creation"
                )
              }
            : {})
        },
        {
          label: 'Cluster IPs',
          value: Array.isArray(spec.clusterIPs)
            ? spec.clusterIPs.filter((s): s is string => typeof s === 'string').join(', ') || '—'
            : '—',
          mono: true,
          ...(Array.isArray(spec.clusterIPs) && spec.clusterIPs.length > 0
            ? {
                edit: editLocked(
                  ['spec', 'clusterIPs'],
                  { type: 'stringList' },
                  "A Service's clusterIPs cannot be changed after creation"
                )
              }
            : {})
        },
        {
          label: 'IP Families',
          value: Array.isArray(spec.ipFamilies)
            ? spec.ipFamilies.filter((s): s is string => typeof s === 'string').join(', ') || '—'
            : '—',
          ...(Array.isArray(spec.ipFamilies) && spec.ipFamilies.length > 0
            ? {
                edit: editLocked(
                  ['spec', 'ipFamilies'],
                  { type: 'stringList' },
                  "A Service's ipFamilies cannot be changed after creation"
                )
              }
            : {})
        },
        { label: 'IP Family Policy', value: str(spec.ipFamilyPolicy) || '—' },
        { label: 'External IPs', value: formatServiceExternalIps(spec, status), mono: true }
      );

      if (spec.internalTrafficPolicy !== undefined) {
        rows.push({
          label: 'Internal Traffic Policy',
          value: str(spec.internalTrafficPolicy) || '—'
        });
      }
      if (spec.externalTrafficPolicy !== undefined) {
        rows.push({
          label: 'External Traffic Policy',
          value: str(spec.externalTrafficPolicy) || '—',
          edit: editEnum(['spec', 'externalTrafficPolicy'], ['Cluster', 'Local'], {
            clearable: true
          })
        });
      } else {
        rows.push(
          unsetRow(
            'External Traffic Policy',
            editEnum(['spec', 'externalTrafficPolicy'], ['Cluster', 'Local'], { clearable: true })
          )
        );
      }

      const sections: OverviewSection[] = [{ rows }];

      if (selectorRows.length > 0) {
        sections.push({
          title: 'Selector',
          rows: selectorRows,
          mapEdit: { path: ['spec', 'selector'], label: 'Selector' }
        });
      }

      const ports = Array.isArray(spec.ports) ? spec.ports.filter(isRecord) : [];
      if (ports.length > 0) {
        sections.push({
          title: 'Ports',
          rows: [],
          table: {
            headers: ['Name', 'Port', 'Target Port', 'Node Port', 'Protocol'],
            kinds: ['text', 'number', 'text', 'text', 'text'],
            lines: ports.map(p => [
              typeof p.name === 'string' ? p.name : '—',
              p.port !== undefined ? String(p.port) : '—',
              p.targetPort !== undefined ? String(p.targetPort) : '—',
              p.nodePort !== undefined ? String(p.nodePort) : '—',
              typeof p.protocol === 'string' ? p.protocol : 'TCP'
            ]),
            edit: {
              path: ['spec', 'ports'],
              columns: [
                undefined,
                { field: ['port'], control: { type: 'int', min: 1, max: 65535 } },
                { field: ['targetPort'], control: { type: 'intOrString' } },
                { field: ['nodePort'], control: { type: 'int', min: 1, max: 65535 } },
                undefined
              ],
              addable: true,
              removable: true
            }
          }
        });
      }

      return sections;
    }
  },

  // 2. Endpoints
  {
    group: '',
    kind: 'Endpoints',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const subsets = Array.isArray(obj.subsets) ? obj.subsets.filter(isRecord) : [];

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (name) {
        rows.push({
          label: 'Associated Service',
          value: name,
          mono: true,
          link: { kind: 'Service', name, ...(namespace ? { namespace } : {}) }
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      // Addresses table
      const addressLines: string[][] = [];
      const addressLinks: Array<Array<KubeLinkTarget | undefined>> = [];
      subsets.forEach(sub => {
        const addrs = Array.isArray(sub.addresses) ? sub.addresses.filter(isRecord) : [];
        addrs.forEach(addr => {
          const ip = typeof addr.ip === 'string' ? addr.ip : '—';
          const hostname = typeof addr.hostname === 'string' ? addr.hostname : '—';
          const targetRef = isRecord(addr.targetRef) ? addr.targetRef : undefined;
          const targetName = targetRef && typeof targetRef.name === 'string' ? targetRef.name : '—';
          const targetKind =
            targetRef && typeof targetRef.kind === 'string' ? targetRef.kind : 'Pod';
          const targetNs =
            targetRef && typeof targetRef.namespace === 'string' ? targetRef.namespace : namespace;
          const node = typeof addr.nodeName === 'string' ? addr.nodeName : '—';
          addressLines.push([ip, hostname, targetName, node, 'True']);
          addressLinks.push([
            undefined,
            undefined,
            targetName !== '—'
              ? {
                  kind: targetKind,
                  name: targetName,
                  ...(targetNs ? { namespace: targetNs } : {})
                }
              : undefined,
            node !== '—' ? { kind: 'Node', name: node } : undefined,
            undefined
          ]);
        });

        const notReady = Array.isArray(sub.notReadyAddresses)
          ? sub.notReadyAddresses.filter(isRecord)
          : [];
        notReady.forEach(addr => {
          const ip = typeof addr.ip === 'string' ? addr.ip : '—';
          const hostname = typeof addr.hostname === 'string' ? addr.hostname : '—';
          const targetRef = isRecord(addr.targetRef) ? addr.targetRef : undefined;
          const targetName = targetRef && typeof targetRef.name === 'string' ? targetRef.name : '—';
          const targetKind =
            targetRef && typeof targetRef.kind === 'string' ? targetRef.kind : 'Pod';
          const targetNs =
            targetRef && typeof targetRef.namespace === 'string' ? targetRef.namespace : namespace;
          const node = typeof addr.nodeName === 'string' ? addr.nodeName : '—';
          addressLines.push([ip, hostname, targetName, node, 'False']);
          addressLinks.push([
            undefined,
            undefined,
            targetName !== '—'
              ? {
                  kind: targetKind,
                  name: targetName,
                  ...(targetNs ? { namespace: targetNs } : {})
                }
              : undefined,
            node !== '—' ? { kind: 'Node', name: node } : undefined,
            undefined
          ]);
        });
      });

      if (addressLines.length > 0) {
        sections.push({
          title: 'Addresses',
          rows: [],
          table: {
            headers: ['IP', 'Hostname', 'Target', 'Node', 'Ready'],
            kinds: ['text', 'text', 'link', 'link', 'status'],
            lines: addressLines,
            links: addressLinks
          }
        });
      }

      // Ports table
      const portLines: string[][] = [];
      subsets.forEach(sub => {
        const ports = Array.isArray(sub.ports) ? sub.ports.filter(isRecord) : [];
        ports.forEach(p => {
          const port = p.port !== undefined ? String(p.port) : '—';
          const pName = typeof p.name === 'string' ? p.name : '—';
          const proto = typeof p.protocol === 'string' ? p.protocol : '—';
          portLines.push([port, pName, proto]);
        });
      });

      if (portLines.length > 0) {
        sections.push({
          title: 'Ports',
          rows: [],
          table: {
            headers: ['Port', 'Name', 'Protocol'],
            kinds: ['number', 'text', 'text'],
            lines: portLines
          }
        });
      }

      return sections;
    }
  },

  // 3. EndpointSlice
  {
    group: 'discovery.k8s.io',
    kind: 'EndpointSlice',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const endpoints = Array.isArray(obj.endpoints) ? obj.endpoints.filter(isRecord) : [];
      const ports = Array.isArray(obj.ports) ? obj.ports.filter(isRecord) : [];

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';
      const labels = isRecord(metadata.labels) ? metadata.labels : {};
      const serviceName =
        typeof labels['kubernetes.io/service-name'] === 'string'
          ? labels['kubernetes.io/service-name']
          : undefined;

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (serviceName) {
        rows.push({
          label: 'Service',
          value: serviceName,
          mono: true,
          link: { kind: 'Service', name: serviceName, ...(namespace ? { namespace } : {}) }
        });
      }

      rows.push({ label: 'Address Type', value: str(obj.addressType) ?? 'IPv4' });

      const sections: OverviewSection[] = [{ rows }];

      // Endpoints table
      const epLines: string[][] = [];
      const epLinks: Array<Array<KubeLinkTarget | undefined>> = [];
      endpoints.forEach(ep => {
        const addrs = Array.isArray(ep.addresses)
          ? ep.addresses.filter((a): a is string => typeof a === 'string').join(', ') || '—'
          : '—';
        const isReady =
          isRecord(ep.conditions) && typeof ep.conditions.ready === 'boolean'
            ? ep.conditions.ready
            : undefined;
        const readyCond = isReady !== undefined ? (isReady ? 'True' : 'False') : '—';
        const targetRef = isRecord(ep.targetRef) ? ep.targetRef : undefined;
        const targetName = targetRef && typeof targetRef.name === 'string' ? targetRef.name : '—';
        const targetKind = targetRef && typeof targetRef.kind === 'string' ? targetRef.kind : 'Pod';
        const targetNs =
          targetRef && typeof targetRef.namespace === 'string' ? targetRef.namespace : namespace;
        const node = typeof ep.nodeName === 'string' ? ep.nodeName : '—';
        const zone = typeof ep.zone === 'string' ? ep.zone : '—';
        epLines.push([addrs, readyCond, targetName, node, zone]);
        epLinks.push([
          undefined,
          undefined,
          targetName !== '—'
            ? {
                kind: targetKind,
                name: targetName,
                ...(targetNs ? { namespace: targetNs } : {})
              }
            : undefined,
          node !== '—' ? { kind: 'Node', name: node } : undefined,
          undefined
        ]);
      });

      if (epLines.length > 0) {
        sections.push({
          title: 'Endpoints',
          rows: [],
          table: {
            headers: ['Addresses', 'Ready', 'Target', 'Node', 'Zone'],
            kinds: ['text', 'status', 'link', 'link', 'text'],
            lines: epLines,
            links: epLinks
          }
        });
      }

      // Ports table
      const portLines: string[][] = [];
      ports.forEach(p => {
        const pName = typeof p.name === 'string' ? p.name : '—';
        const port = p.port !== undefined ? String(p.port) : '—';
        const proto = typeof p.protocol === 'string' ? p.protocol : '—';
        const appProto = typeof p.appProtocol === 'string' ? p.appProtocol : '—';
        portLines.push([pName, port, proto, appProto]);
      });

      if (portLines.length > 0) {
        sections.push({
          title: 'Ports',
          rows: [],
          table: {
            headers: ['Name', 'Port', 'Protocol', 'App Protocol'],
            kinds: ['text', 'number', 'text', 'text'],
            lines: portLines
          }
        });
      }

      return sections;
    }
  },

  // 4. Ingress
  {
    group: 'networking.k8s.io',
    kind: 'Ingress',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const status = isRecord(obj.status) ? obj.status : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';
      const annotations = isRecord(metadata.annotations) ? metadata.annotations : {};
      const ingressClassName =
        str(spec.ingressClassName) ||
        (typeof annotations['kubernetes.io/ingress.class'] === 'string'
          ? annotations['kubernetes.io/ingress.class']
          : undefined);

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (ingressClassName) {
        rows.push({
          label: 'Ingress Class',
          value: ingressClassName,
          mono: true,
          link: { kind: 'IngressClass', name: ingressClassName },
          edit: editString(['spec', 'ingressClassName'], { clearable: true })
        });
      } else {
        rows.push(
          unsetRow(
            'Ingress Class',
            editString(['spec', 'ingressClassName'], { clearable: true }),
            true
          )
        );
      }

      const defaultBackend = isRecord(spec.defaultBackend) ? spec.defaultBackend : undefined;
      const defaultBackendSvc =
        defaultBackend &&
        isRecord(defaultBackend.service) &&
        typeof defaultBackend.service.name === 'string'
          ? defaultBackend.service.name
          : defaultBackend && typeof defaultBackend.serviceName === 'string'
            ? defaultBackend.serviceName
            : undefined;

      if (defaultBackendSvc) {
        rows.push({
          label: 'Default Backend',
          value: defaultBackendSvc,
          mono: true,
          link: { kind: 'Service', name: defaultBackendSvc, ...(namespace ? { namespace } : {}) }
        });
      }

      // Collect ports
      const portSet = new Set<string>();
      const rules = Array.isArray(spec.rules) ? spec.rules.filter(isRecord) : [];
      rules.forEach(r => {
        const http = isRecord(r.http) ? r.http : {};
        const paths = Array.isArray(http.paths) ? http.paths.filter(isRecord) : [];
        paths.forEach(p => {
          const backend = isRecord(p.backend) ? p.backend : {};
          const svc = isRecord(backend.service) ? backend.service : {};
          const portObj = isRecord(svc.port) ? svc.port : {};
          const portVal =
            portObj.number !== undefined
              ? String(portObj.number)
              : typeof portObj.name === 'string'
                ? portObj.name
                : backend.servicePort !== undefined
                  ? String(backend.servicePort)
                  : undefined;
          if (portVal) portSet.add(portVal);
        });
      });

      const portsStr = portSet.size > 0 ? Array.from(portSet).join(', ') : '80';
      rows.push(
        { label: 'Ports', value: portsStr },
        { label: 'Load Balancers', value: formatIngressLoadBalancers(status) }
      );

      const sections: OverviewSection[] = [{ rows }];

      // Rules table: Host · Path · Path Type · Backend Service · Port
      const ruleLines: string[][] = [];
      const ruleLinks: Array<Array<KubeLinkTarget | undefined>> = [];
      rules.forEach(r => {
        const host = typeof r.host === 'string' && r.host ? r.host : '*';
        const http = isRecord(r.http) ? r.http : {};
        const paths = Array.isArray(http.paths) ? http.paths.filter(isRecord) : [];
        if (paths.length === 0) {
          ruleLines.push([host, '—', '—', '—', '—']);
          ruleLinks.push([undefined, undefined, undefined, undefined, undefined]);
        } else {
          paths.forEach(p => {
            const path = typeof p.path === 'string' ? p.path : '—';
            const pathType = typeof p.pathType === 'string' ? p.pathType : '—';
            const backend = isRecord(p.backend) ? p.backend : {};
            const svc = isRecord(backend.service) ? backend.service : {};
            const sName =
              typeof svc.name === 'string'
                ? svc.name
                : typeof backend.serviceName === 'string'
                  ? backend.serviceName
                  : '—';
            const portObj = isRecord(svc.port) ? svc.port : {};
            const sPort =
              portObj.number !== undefined
                ? String(portObj.number)
                : typeof portObj.name === 'string'
                  ? portObj.name
                  : backend.servicePort !== undefined
                    ? String(backend.servicePort)
                    : '—';
            ruleLines.push([host, path, pathType, sName, sPort]);
            ruleLinks.push([
              undefined,
              undefined,
              undefined,
              sName !== '—'
                ? { kind: 'Service', name: sName, ...(namespace ? { namespace } : {}) }
                : undefined,
              undefined
            ]);
          });
        }
      });

      if (ruleLines.length === 0 && defaultBackendSvc) {
        ruleLines.push(['*', '/', '—', defaultBackendSvc, '—']);
        ruleLinks.push([
          undefined,
          undefined,
          undefined,
          { kind: 'Service', name: defaultBackendSvc, ...(namespace ? { namespace } : {}) },
          undefined
        ]);
      }

      if (ruleLines.length > 0) {
        sections.push({
          title: 'Rules',
          rows: [],
          table: {
            headers: ['Host', 'Path', 'Path Type', 'Backend Service', 'Port'],
            kinds: ['text', 'text', 'text', 'link', 'text'],
            lines: ruleLines,
            links: ruleLinks
          }
        });
      }

      // TLS table: Hosts · Secret
      const tls = Array.isArray(spec.tls) ? spec.tls.filter(isRecord) : [];
      if (tls.length > 0) {
        const tlsLines: string[][] = [];
        const tlsLinks: Array<Array<KubeLinkTarget | undefined>> = [];
        tls.forEach(t => {
          const hosts = Array.isArray(t.hosts)
            ? t.hosts.filter((h): h is string => typeof h === 'string').join(', ') || '—'
            : '—';
          const secretName = typeof t.secretName === 'string' ? t.secretName : '—';
          tlsLines.push([hosts, secretName]);
          tlsLinks.push([
            undefined,
            secretName !== '—'
              ? { kind: 'Secret', name: secretName, ...(namespace ? { namespace } : {}) }
              : undefined
          ]);
        });

        sections.push({
          title: 'TLS',
          rows: [],
          table: {
            headers: ['Hosts', 'Secret'],
            kinds: ['text', 'link'],
            lines: tlsLines,
            links: tlsLinks,
            edit: {
              path: ['spec', 'tls'],
              columns: [
                { field: ['hosts'], control: { type: 'stringList' } },
                { field: ['secretName'], control: { type: 'string' } }
              ],
              addable: true,
              removable: true
            }
          }
        });
      }

      return sections;
    }
  },

  // 5. IngressClass
  {
    group: 'networking.k8s.io',
    kind: 'IngressClass',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const annotations = isRecord(metadata.annotations) ? metadata.annotations : {};
      const isDefault = annotations['ingressclass.kubernetes.io/is-default-class'] === 'true';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: str(metadata.name) ?? '', mono: true }
      ];

      if (isDefault) {
        rows.push({ label: 'Default Class', value: 'Yes', tone: 'warn' });
      }

      rows.push({
        label: 'Controller',
        value: str(spec.controller) || '—',
        mono: true,
        ...(spec.controller !== undefined
          ? {
              edit: editLocked(
                ['spec', 'controller'],
                { type: 'string' },
                "An IngressClass's controller is immutable"
              )
            }
          : {})
      });

      const sections: OverviewSection[] = [{ rows }];

      // Parameters section (omit if absent or empty)
      const params = isRecord(spec.parameters) ? spec.parameters : undefined;
      if (params && (params.name || params.kind || params.apiGroup || params.scope)) {
        const pName = str(params.name) || '—';
        const pKind = str(params.kind);
        sections.push({
          title: 'Parameters',
          rows: [
            {
              label: 'Name',
              value: pName,
              mono: true,
              link: pName !== '—' && pKind ? { kind: pKind, name: pName } : undefined
            },
            { label: 'Scope', value: str(params.scope) || '—' },
            { label: 'Kind', value: pKind || '—' },
            { label: 'API Group', value: str(params.apiGroup) || '—' }
          ]
        });
      }

      return sections;
    }
  },

  // 6. NetworkPolicy
  {
    group: 'networking.k8s.io',
    kind: 'NetworkPolicy',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      const podSelectorObj = isRecord(spec.podSelector) ? spec.podSelector : undefined;
      const podSelectorLabels =
        podSelectorObj && isRecord(podSelectorObj.matchLabels) ? podSelectorObj.matchLabels : {};

      const policyTypes = Array.isArray(spec.policyTypes)
        ? spec.policyTypes.filter((t): t is string => typeof t === 'string')
        : ['Ingress'];

      rows.push({ label: 'Policy Types', value: policyTypes.join(', ') });

      const selectorRows: OverviewRow[] = Object.entries(podSelectorLabels).map(([k, v]) => ({
        label: k,
        value: String(v),
        mono: true
      }));

      const sections: OverviewSection[] = [
        { rows },
        {
          title: 'Pod Selector',
          rows: selectorRows,
          // An empty selector is a fact, not a gap: it selects every pod in the namespace.
          emptyText: 'Selects all pods ({})',
          mapEdit: { path: ['spec', 'podSelector', 'matchLabels'], label: 'Pod Selector' }
        }
      ];

      if (policyTypes.includes('Ingress')) {
        const ingressRules = Array.isArray(spec.ingress) ? spec.ingress.filter(isRecord) : [];
        const lines: string[][] =
          ingressRules.length > 0
            ? ingressRules.map(r => [
                parseNetworkPolicyPorts(r.ports),
                parseNetworkPolicyPeers(r.from)
              ])
            : [['—', 'Isolating Ingress traffic: No ingress allowed (block all incoming traffic)']];
        sections.push({
          title: 'Ingress',
          rows: [],
          table: {
            headers: ['Ports', 'From'],
            kinds: ['text', 'text'],
            lines
          }
        });
      }

      if (policyTypes.includes('Egress')) {
        const egressRules = Array.isArray(spec.egress) ? spec.egress.filter(isRecord) : [];
        const lines: string[][] =
          egressRules.length > 0
            ? egressRules.map(r => [
                parseNetworkPolicyPorts(r.ports),
                parseNetworkPolicyEgressPeers(r.to)
              ])
            : [['—', 'Isolating Egress traffic: No egress allowed (block all outgoing traffic)']];
        sections.push({
          title: 'Egress',
          rows: [],
          table: {
            headers: ['Ports', 'To'],
            kinds: ['text', 'text'],
            lines
          }
        });
      }

      return sections;
    }
  },

  // 7. ConfigMap
  {
    group: '',
    kind: 'ConfigMap',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const data = isRecord(obj.data) ? obj.data : {};
      const binaryData = isRecord(obj.binaryData) ? obj.binaryData : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (typeof obj.immutable === 'boolean') {
        rows.push({ label: 'Immutable', value: obj.immutable ? 'true' : 'false' });
      }

      const sections: OverviewSection[] = [{ rows }];

      const isImmutable = obj.immutable === true;
      const dataEntries = Object.entries(data);
      if (dataEntries.length > 0) {
        const lines = dataEntries.map(([k, v]) => [k, typeof v === 'string' ? v : '']);
        sections.push({
          title: 'Data',
          rows: [],
          table: {
            headers: ['Key', 'Value'],
            kinds: ['text', 'text'],
            lines
          },
          ...(!isImmutable ? { mapEdit: { path: ['data'], label: 'Data' } } : {})
        });
      }

      const binaryEntries = Object.entries(binaryData);
      if (binaryEntries.length > 0) {
        const lines = binaryEntries.map(([k, v]) => [
          k,
          sizeText(typeof v === 'string' ? base64Bytes(v) : 0)
        ]);
        sections.push({
          title: 'Binary Data',
          rows: [],
          table: {
            headers: ['Key', 'Size'],
            kinds: ['text', 'text'],
            lines
          }
        });
      }

      return sections;
    }
  },

  // 8. Secret
  {
    group: '',
    kind: 'Secret',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const data = isRecord(obj.data) ? obj.data : {};
      const stringData = isRecord(obj.stringData) ? obj.stringData : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      rows.push({ label: 'Secret Type', value: str(obj.type) ?? 'Opaque', mono: true });

      if (typeof obj.immutable === 'boolean') {
        rows.push({ label: 'Immutable', value: obj.immutable ? 'true' : 'false' });
      }

      const sections: OverviewSection[] = [{ rows }];

      // Secret values are NEVER printed - only key names and sizes.
      const lines: string[][] = [];
      Object.entries(data).forEach(([k, v]) => {
        const size =
          typeof v === 'string' && v.length > 0 && v !== REDACTED ? sizeText(base64Bytes(v)) : '—';
        lines.push([k, size]);
      });
      Object.entries(stringData).forEach(([k, v]) => {
        if (!lines.some(l => l[0] === k)) {
          const size =
            typeof v === 'string' && v.length > 0 && v !== REDACTED ? sizeText(utf8Length(v)) : '—';
          lines.push([k, size]);
        }
      });

      // The values of a stored Secret come redacted, so no size is known: its keys are listed with their actions instead.
      if (lines.some(([, size]) => size !== '—')) {
        sections.push({
          title: 'Data',
          rows: [],
          table: {
            headers: ['Key', 'Size'],
            kinds: ['text', 'text'],
            lines
          }
        });
      }

      return sections;
    }
  },

  // 9. ResourceQuota
  {
    group: '',
    kind: 'ResourceQuota',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const status = isRecord(obj.status) ? obj.status : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (Array.isArray(spec.scopes) && spec.scopes.length > 0) {
        rows.push({
          label: 'Scopes',
          value: spec.scopes.filter((s): s is string => typeof s === 'string').join(', ')
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      const specHard = isRecord(spec.hard) ? spec.hard : {};
      const statusHard = isRecord(status.hard) ? status.hard : {};
      const statusUsed = isRecord(status.used) ? status.used : {};

      const resourceKeys = Array.from(
        new Set([...Object.keys(specHard), ...Object.keys(statusHard)])
      );

      if (resourceKeys.length > 0) {
        const lines = resourceKeys.map(key => {
          const hardVal = String(statusHard[key] ?? specHard[key] ?? '0');
          const usedVal = String(statusUsed[key] ?? '0');
          const hardNum = parseK8sQuantity(hardVal);
          const usedNum = parseK8sQuantity(usedVal);
          const pct = hardNum > 0 ? Math.min(100, Math.round((usedNum / hardNum) * 100)) : 0;
          return [key, usedVal, hardVal, String(pct)];
        });

        sections.push({
          title: 'Quotas',
          rows: [],
          table: {
            headers: ['Resource', 'Used', 'Hard', '%'],
            kinds: ['text', 'text', 'text', 'number'],
            lines,
            // The limit is `spec.hard`; what the table shows may be `status.hard`, which the quota controller copies from it.
            // Used and % are the controller's own and stay read-only; a resource only the status names has no limit to change.
            cellEdits: resourceKeys.map(key =>
              Object.hasOwn(specHard, key)
                ? [undefined, undefined, editQuantity(['spec', 'hard', key]), undefined]
                : []
            )
          }
        });
      }

      return sections;
    }
  },

  // 10. LimitRange
  {
    group: '',
    kind: 'LimitRange',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      const limits = Array.isArray(spec.limits) ? spec.limits.filter(isRecord) : [];
      const lines: string[][] = [];

      limits.forEach(limit => {
        const limitType = typeof limit.type === 'string' && limit.type ? limit.type : 'Resource';
        const minObj = isRecord(limit.min) ? limit.min : {};
        const maxObj = isRecord(limit.max) ? limit.max : {};
        const defObj = isRecord(limit.default) ? limit.default : {};
        const defReqObj = isRecord(limit.defaultRequest) ? limit.defaultRequest : {};
        const ratioObj = isRecord(limit.maxLimitRequestRatio) ? limit.maxLimitRequestRatio : {};

        const resourceKeys = Array.from(
          new Set([
            ...Object.keys(minObj),
            ...Object.keys(maxObj),
            ...Object.keys(defObj),
            ...Object.keys(defReqObj),
            ...Object.keys(ratioObj)
          ])
        );

        resourceKeys.forEach(resKey => {
          const min = minObj[resKey] !== undefined ? String(minObj[resKey]) : '—';
          const max = maxObj[resKey] !== undefined ? String(maxObj[resKey]) : '—';
          const def = defObj[resKey] !== undefined ? String(defObj[resKey]) : '—';
          const defReq = defReqObj[resKey] !== undefined ? String(defReqObj[resKey]) : '—';
          const ratio = ratioObj[resKey] !== undefined ? String(ratioObj[resKey]) : '—';
          lines.push([limitType, resKey, min, max, def, defReq, ratio]);
        });
      });

      if (lines.length > 0) {
        sections.push({
          title: 'Limits',
          rows: [],
          table: {
            headers: ['Type', 'Resource', 'Min', 'Max', 'Default', 'Default Request', 'Ratio'],
            kinds: ['text', 'text', 'text', 'text', 'text', 'text', 'text'],
            lines
          }
        });
      }

      return sections;
    }
  },

  // 11. HorizontalPodAutoscaler
  {
    group: 'autoscaling',
    kind: 'HorizontalPodAutoscaler',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const status = isRecord(obj.status) ? obj.status : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const scaleTarget = isRecord(spec.scaleTargetRef) ? spec.scaleTargetRef : {};
      const targetKind = str(scaleTarget.kind) ?? '';
      const targetName = str(scaleTarget.name) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (targetKind && targetName) {
        rows.push({
          label: 'Reference',
          value: `${targetKind}/${targetName}`,
          mono: true,
          link: { kind: targetKind, name: targetName, ...(namespace ? { namespace } : {}) },
          edit: editLocked(
            ['spec', 'scaleTargetRef'],
            { type: 'string' },
            "An HPA's scaleTargetRef cannot be changed after creation"
          )
        });
      } else {
        rows.push({ label: 'Reference', value: '—' });
      }

      const minPods = typeof spec.minReplicas === 'number' ? spec.minReplicas : 1;
      const maxPods = typeof spec.maxReplicas === 'number' ? spec.maxReplicas : 1;
      const currentReplicas =
        typeof status.currentReplicas === 'number' ? status.currentReplicas : 0;
      const desiredReplicas =
        typeof status.desiredReplicas === 'number' ? status.desiredReplicas : currentReplicas;

      rows.push(
        {
          label: 'Min Pods',
          value: String(minPods),
          edit: editInt(['spec', 'minReplicas'], { min: 1, clearable: true })
        },
        {
          label: 'Max Pods',
          value: String(maxPods),
          edit: editInt(['spec', 'maxReplicas'], { min: 1 })
        },
        { label: 'Replicas', value: `${currentReplicas} current / ${desiredReplicas} desired` },
        { label: 'Status', value: formatHpaStatusText(status) }
      );

      const sections: OverviewSection[] = [{ rows }];

      const metricsList = extractHpaMetrics(spec, status);
      if (metricsList.length > 0) {
        const specMetrics = Array.isArray(spec.metrics) ? spec.metrics.filter(isRecord) : [];
        const isSpecMetrics = specMetrics.length > 0;
        sections.push({
          title: 'Configured Metrics',
          rows: [],
          table: {
            headers: ['Type', 'Name', 'Current', 'Target'],
            kinds: ['text', 'text', 'text', 'text'],
            lines: metricsList.map(m => [m.type, m.name, m.current, m.target]),
            // The lines are the spec's metrics in order only when the old `targetCPUUtilizationPercentage` did not add one first.
            ...(isSpecMetrics && typeof spec.targetCPUUtilizationPercentage !== 'number'
              ? {
                  edit: {
                    path: ['spec', 'metrics'],
                    // Only a Resource metric has a utilisation target here; the others are edited in the YAML.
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
                  }
                }
              : {})
          }
        });
      }

      if (isRecord(spec.behavior)) {
        const behaviorRows: OverviewRow[] = [];
        const scaleUp = isRecord(spec.behavior.scaleUp) ? spec.behavior.scaleUp : undefined;
        if (scaleUp) {
          if (scaleUp.stabilizationWindowSeconds !== undefined) {
            behaviorRows.push({
              label: 'Scale Up Stabilization Window',
              value: `${scaleUp.stabilizationWindowSeconds}s`
            });
          }
          if (scaleUp.selectPolicy !== undefined) {
            behaviorRows.push({
              label: 'Scale Up Select Policy',
              value: String(scaleUp.selectPolicy)
            });
          }
        }

        const scaleDown = isRecord(spec.behavior.scaleDown) ? spec.behavior.scaleDown : undefined;
        if (scaleDown) {
          if (scaleDown.stabilizationWindowSeconds !== undefined) {
            behaviorRows.push({
              label: 'Scale Down Stabilization Window',
              value: `${scaleDown.stabilizationWindowSeconds}s`
            });
          }
          if (scaleDown.selectPolicy !== undefined) {
            behaviorRows.push({
              label: 'Scale Down Select Policy',
              value: String(scaleDown.selectPolicy)
            });
          }
        }

        if (behaviorRows.length > 0) {
          sections.push({
            title: 'Behavior',
            rows: behaviorRows
          });
        }
      }

      return sections;
    }
  },

  // 12. PodDisruptionBudget
  {
    group: 'policy',
    kind: 'PodDisruptionBudget',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};
      const status = isRecord(obj.status) ? obj.status : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';

      const currentHealthy = typeof status.currentHealthy === 'number' ? status.currentHealthy : 0;
      const desiredHealthy = typeof status.desiredHealthy === 'number' ? status.desiredHealthy : 0;

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      const selectorObj = isRecord(spec.selector) ? spec.selector : undefined;
      const selectorLabels =
        selectorObj && isRecord(selectorObj.matchLabels) ? selectorObj.matchLabels : undefined;

      if (spec.minAvailable !== undefined) {
        rows.push({
          label: 'Min Available',
          value: String(spec.minAvailable),
          edit: editIntOrPercent(['spec', 'minAvailable'], { clearable: true })
        });
      } else {
        rows.push({
          ...unsetRow(
            'Min Available',
            editIntOrPercent(['spec', 'minAvailable'], { clearable: true })
          ),
          value: 'N/A'
        });
      }

      if (spec.maxUnavailable !== undefined) {
        rows.push({
          label: 'Max Unavailable',
          value: String(spec.maxUnavailable),
          edit: editIntOrPercent(['spec', 'maxUnavailable'], { clearable: true })
        });
      } else {
        rows.push({
          ...unsetRow(
            'Max Unavailable',
            editIntOrPercent(['spec', 'maxUnavailable'], { clearable: true })
          ),
          value: 'N/A'
        });
      }

      if (spec.unhealthyPodEvictionPolicy !== undefined) {
        rows.push({
          label: 'Unhealthy Pod Eviction Policy',
          value: str(spec.unhealthyPodEvictionPolicy) || '—',
          edit: editEnum(
            ['spec', 'unhealthyPodEvictionPolicy'],
            ['IfHealthyBudget', 'AlwaysAllow'],
            { clearable: true }
          )
        });
      }

      rows.push(
        { label: 'Current Healthy', value: String(currentHealthy) },
        { label: 'Desired Healthy', value: String(desiredHealthy) }
      );

      if (status.disruptionsAllowed !== undefined) {
        const disruptionsAllowed =
          typeof status.disruptionsAllowed === 'number'
            ? status.disruptionsAllowed
            : Number(status.disruptionsAllowed);
        rows.push({
          label: 'Disruptions Allowed',
          value: String(status.disruptionsAllowed),
          tone: disruptionsAllowed > 0 ? 'ok' : 'warn'
        });
      }

      if (status.expectedPods !== undefined) {
        rows.push({ label: 'Total Expected Pods', value: String(status.expectedPods) });
      }

      // A selector with only `matchExpressions` (or none) has no labels to edit as a grid: it stays one line of text, as before.
      const hasSelectorLabels = !!selectorLabels && Object.keys(selectorLabels).length > 0;
      if (!hasSelectorLabels) {
        rows.push({
          label: 'Selector',
          value: selectorObj ? formatSelector(selectorObj as Record<string, unknown>) : '—'
        });
      }

      const sections: OverviewSection[] = [{ rows }];

      if (selectorLabels && hasSelectorLabels) {
        sections.push({
          title: 'Selector',
          rows: Object.entries(selectorLabels).map(([k, v]) => ({
            label: k,
            value: String(v),
            mono: true
          })),
          mapEdit: { path: ['spec', 'selector', 'matchLabels'], label: 'Selector' }
        });
      }

      return sections;
    }
  },

  // 13. PriorityClass
  {
    group: 'scheduling.k8s.io',
    kind: 'PriorityClass',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const val = typeof obj.value === 'number' ? obj.value : 0;
      const globalDefault = obj.globalDefault === true;
      const preemptionPolicy = str(obj.preemptionPolicy) || 'PreemptLowerPriority';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: str(metadata.name) ?? '', mono: true },
        {
          label: 'Value',
          value: val.toLocaleString(),
          mono: true,
          ...(obj.value !== undefined
            ? {
                edit: editLocked(
                  ['value'],
                  { type: 'int' },
                  "A PriorityClass's value cannot be changed after creation"
                )
              }
            : {})
        },
        {
          label: 'Global Default',
          value: globalDefault ? 'true' : 'false',
          ...(globalDefault ? { tone: 'ok' as const } : {}),
          edit: editBool(['globalDefault'])
        },
        {
          label: 'Preemption Policy',
          value: preemptionPolicy,
          mono: true,
          edit: editLocked(
            ['preemptionPolicy'],
            { type: 'enum', options: ['PreemptLowerPriority', 'Never'] },
            "A PriorityClass's preemptionPolicy cannot be changed after creation"
          )
        }
      ];

      if (typeof obj.description === 'string' && obj.description) {
        rows.push({
          label: 'Description',
          value: obj.description,
          edit: editString(['description'], { clearable: true })
        });
      } else {
        rows.push(unsetRow('Description', editString(['description'], { clearable: true })));
      }

      return [{ rows }];
    }
  },

  // 14. RuntimeClass
  {
    group: 'node.k8s.io',
    kind: 'RuntimeClass',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const handler = str(obj.handler) ?? '';

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: str(metadata.name) ?? '', mono: true },
        {
          label: 'Handler',
          value: handler,
          mono: true,
          ...(obj.handler !== undefined
            ? {
                edit: editLocked(
                  ['handler'],
                  { type: 'string' },
                  "A RuntimeClass's handler is immutable"
                )
              }
            : {})
        }
      ];

      const overhead =
        isRecord(obj.overhead) && isRecord(obj.overhead.podFixed)
          ? obj.overhead.podFixed
          : undefined;
      if (overhead) {
        const parts: string[] = [];
        if (typeof overhead.cpu === 'string') parts.push(`CPU: ${overhead.cpu}`);
        if (typeof overhead.memory === 'string') parts.push(`Memory: ${overhead.memory}`);
        if (parts.length > 0) {
          rows.push({
            label: 'Overhead',
            value: parts.join(', '),
            edit: editLocked(
              ['overhead', 'podFixed'],
              { type: 'string' },
              "A RuntimeClass's overhead is immutable"
            )
          });
        }
      }

      const scheduling = isRecord(obj.scheduling) ? obj.scheduling : undefined;
      const nodeSelectorMap =
        scheduling && isRecord(scheduling.nodeSelector) ? scheduling.nodeSelector : {};
      const nodeSelectorEntries = Object.entries(nodeSelectorMap);
      const nodeSelectorStr =
        nodeSelectorEntries.length > 0
          ? nodeSelectorEntries.map(([k, v]) => `${k}=${String(v)}`).join(', ')
          : '—';
      rows.push({
        label: 'Node Selector',
        value: nodeSelectorStr,
        ...(scheduling && isRecord(scheduling.nodeSelector)
          ? {
              edit: editLocked(
                ['scheduling', 'nodeSelector'],
                { type: 'string' },
                "A RuntimeClass's nodeSelector is immutable"
              )
            }
          : {})
      });

      const tolerations =
        scheduling && Array.isArray(scheduling.tolerations)
          ? scheduling.tolerations.filter(isRecord)
          : [];
      rows.push({ label: 'Tolerations', value: `${tolerations.length} Tolerations` });

      const sections: OverviewSection[] = [{ rows }];

      if (tolerations.length > 0) {
        const tolerationLines = tolerations.map(t => [
          typeof t.key === 'string' && t.key ? t.key : '—',
          typeof t.operator === 'string' && t.operator ? t.operator : 'Equal',
          typeof t.value === 'string' && t.value ? t.value : '—',
          typeof t.effect === 'string' && t.effect ? t.effect : '—',
          t.tolerationSeconds !== undefined ? String(t.tolerationSeconds) : '—'
        ]);

        sections.push({
          title: 'Tolerations',
          rows: [],
          table: {
            headers: ['Key', 'Operator', 'Value', 'Effect', 'Seconds'],
            kinds: ['text', 'text', 'text', 'text', 'text'],
            lines: tolerationLines
          }
        });
      }

      return sections;
    }
  },

  // 15. Lease
  {
    group: 'coordination.k8s.io',
    kind: 'Lease',
    summarize: (obj, ctx) => {
      const metadata = isRecord(obj.metadata) ? obj.metadata : {};
      const spec = isRecord(obj.spec) ? obj.spec : {};

      const name = str(metadata.name) ?? '';
      const namespace = str(metadata.namespace) ?? '';
      const holder = str(spec.holderIdentity) || '—';
      const durationSeconds =
        typeof spec.leaseDurationSeconds === 'number' ? spec.leaseDurationSeconds : 0;
      const renewTime = spec.renewTime ? formatCreated(spec.renewTime, ctx.now, ctx.zone) : '—';
      const acquireTime = spec.acquireTime
        ? formatCreated(spec.acquireTime, ctx.now, ctx.zone)
        : undefined;

      const isNodeLease = namespace === 'kube-node-lease' || holder === name;

      const rows: OverviewRow[] = [
        { label: 'Created', value: formatCreated(metadata.creationTimestamp, ctx.now, ctx.zone) },
        { label: 'Name', value: name, mono: true }
      ];

      if (namespace) {
        rows.push({
          label: 'Namespace',
          value: namespace,
          link: { kind: 'Namespace', name: namespace }
        });
      }

      if (spec.holderIdentity !== undefined) {
        rows.push({
          label: 'Holder Identity',
          value: holder,
          mono: true,
          link: isNodeLease && holder !== '—' ? { kind: 'Node', name: holder } : undefined,
          edit: editString(['spec', 'holderIdentity'], { clearable: true })
        });
      } else {
        rows.push(
          unsetRow(
            'Holder Identity',
            editString(['spec', 'holderIdentity'], { clearable: true }),
            true
          )
        );
      }

      if (spec.leaseDurationSeconds !== undefined) {
        rows.push({
          label: 'Lease Duration Seconds',
          value: `${durationSeconds}s`,
          edit: editInt(['spec', 'leaseDurationSeconds'], { min: 1 })
        });
      } else {
        rows.push(
          unsetRow('Lease Duration Seconds', editInt(['spec', 'leaseDurationSeconds'], { min: 1 }))
        );
      }

      rows.push({ label: 'Renew Time', value: renewTime });

      if (acquireTime) {
        rows.push({ label: 'Acquire Time', value: acquireTime });
      }

      if (spec.leaseTransitions !== undefined) {
        rows.push({ label: 'Transitions', value: String(spec.leaseTransitions) });
      }

      return [{ rows }];
    }
  },

  // 16. MutatingWebhookConfiguration
  {
    group: 'admissionregistration.k8s.io',
    kind: 'MutatingWebhookConfiguration',
    summarize: (obj, ctx) => {
      return summarizeWebhookConfig(
        obj as Record<string, unknown>,
        ctx,
        'admissionregistration.k8s.io/v1'
      );
    }
  },

  // 17. ValidatingWebhookConfiguration
  {
    group: 'admissionregistration.k8s.io',
    kind: 'ValidatingWebhookConfiguration',
    summarize: (obj, ctx) => {
      return summarizeWebhookConfig(
        obj as Record<string, unknown>,
        ctx,
        'admissionregistration.k8s.io/v1'
      );
    }
  }
];
