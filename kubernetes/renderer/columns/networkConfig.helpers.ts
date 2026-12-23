import { isRecord } from '@shared/utils/guards';

export function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

export function formatServicePorts(spec: unknown): string {
  if (!isRecord(spec) || !Array.isArray(spec.ports)) return '';
  const portsList = spec.ports.filter(isRecord).map(p => {
    let portStr = p.port !== undefined ? String(p.port) : '';
    if (p.nodePort) {
      portStr += `:${p.nodePort}`;
    } else if (p.targetPort && String(p.targetPort) !== String(p.port)) {
      portStr += `:${p.targetPort}`;
    }
    const proto = typeof p.protocol === 'string' ? p.protocol : 'TCP';
    return `${portStr}/${proto}`;
  });
  return portsList.join(', ');
}

export function formatServiceExternalIps(spec: unknown, status: unknown): string {
  const loadBalancerIngress =
    isRecord(status) && isRecord(status.loadBalancer) && Array.isArray(status.loadBalancer.ingress)
      ? status.loadBalancer.ingress
      : [];

  if (loadBalancerIngress.length > 0) {
    const ips = loadBalancerIngress
      .filter(isRecord)
      .map(i =>
        typeof i.ip === 'string' ? i.ip : typeof i.hostname === 'string' ? i.hostname : ''
      )
      .filter(Boolean)
      .join(', ');
    if (ips) return ips;
  }

  if (isRecord(spec) && Array.isArray(spec.externalIPs) && spec.externalIPs.length > 0) {
    const list = spec.externalIPs.filter((ip): ip is string => typeof ip === 'string');
    if (list.length > 0) return list.join(', ');
  }

  return '—';
}

export function formatSelector(selector: unknown): string {
  if (!isRecord(selector)) return '';
  if (isRecord(selector.matchLabels)) {
    return Object.entries(selector.matchLabels)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(', ');
  }
  if (Array.isArray(selector.matchExpressions)) {
    return selector.matchExpressions
      .filter(isRecord)
      .map(expr => {
        const key = String(expr.key ?? '');
        const op = String(expr.operator ?? '');
        const vals = Array.isArray(expr.values) ? expr.values.join(',') : '';
        if (op === 'In') return `${key} in (${vals})`;
        if (op === 'NotIn') return `${key} not in (${vals})`;
        if (op === 'Exists') return key;
        if (op === 'DoesNotExist') return `!${key}`;
        return `${key} ${op}`;
      })
      .join(', ');
  }
  const entries = Object.entries(selector);
  if (entries.length === 0) return '{}';
  return entries.map(([k, v]) => `${k}=${String(v)}`).join(', ');
}

export function formatEndpointsStr(subsets: unknown): string {
  if (!Array.isArray(subsets)) return '—';
  const ips: string[] = [];
  subsets.filter(isRecord).forEach(sub => {
    const subPorts = Array.isArray(sub.ports) ? sub.ports.filter(isRecord) : [];
    const addrs = Array.isArray(sub.addresses) ? sub.addresses.filter(isRecord) : [];
    addrs.forEach(addr => {
      const ip = typeof addr.ip === 'string' ? addr.ip : '';
      if (!ip) return;
      if (subPorts.length > 0) {
        subPorts.forEach(p => {
          if (p.port !== undefined) {
            ips.push(`${ip}:${p.port}`);
          } else {
            ips.push(ip);
          }
        });
      } else {
        ips.push(ip);
      }
    });
  });
  return ips.join(', ') || '—';
}

export function formatEndpointSliceEndpoints(endpoints: unknown, ports: unknown): string {
  if (!Array.isArray(endpoints)) return '—';
  const rawPorts = Array.isArray(ports) ? ports.filter(isRecord) : [];
  const endpointsList: string[] = [];

  endpoints.filter(isRecord).forEach(ep => {
    const addrs = Array.isArray(ep.addresses)
      ? ep.addresses.filter((a): a is string => typeof a === 'string')
      : [];
    addrs.forEach(addr => {
      if (rawPorts.length > 0) {
        rawPorts.forEach(p => {
          if (p.port !== undefined) {
            endpointsList.push(`${addr}:${p.port}`);
          } else {
            endpointsList.push(addr);
          }
        });
      } else {
        endpointsList.push(addr);
      }
    });
  });

  return endpointsList.join(', ') || '—';
}

export function formatEndpointSlicePorts(ports: unknown): string {
  if (!Array.isArray(ports)) return '—';
  const parts = ports
    .filter(isRecord)
    .map(p => {
      const segs: string[] = [];
      if (p.port !== undefined) segs.push(String(p.port));
      if (typeof p.protocol === 'string') segs.push(p.protocol);
      return segs.join('/');
    })
    .filter(Boolean);
  return parts.join(', ') || '—';
}

export function formatIngressLoadBalancers(status: unknown): string {
  if (
    !isRecord(status) ||
    !isRecord(status.loadBalancer) ||
    !Array.isArray(status.loadBalancer.ingress)
  ) {
    return '—';
  }
  const lbList: string[] = [];
  status.loadBalancer.ingress.filter(isRecord).forEach(lb => {
    if (typeof lb.ip === 'string') lbList.push(lb.ip);
    else if (typeof lb.hostname === 'string') lbList.push(lb.hostname);
  });
  return lbList.join(', ') || '—';
}

export function formatIngressRules(spec: unknown): string {
  if (!isRecord(spec)) return '—';
  const rulesStrList: string[] = [];

  if (Array.isArray(spec.rules)) {
    spec.rules.filter(isRecord).forEach(rule => {
      const host = typeof rule.host === 'string' && rule.host ? rule.host : '*';
      const paths =
        isRecord(rule.http) && Array.isArray(rule.http.paths)
          ? rule.http.paths.filter(isRecord)
          : [];
      paths.forEach(p => {
        const path = typeof p.path === 'string' ? p.path : '/';
        const backend = isRecord(p.backend) ? p.backend : {};
        const svc = isRecord(backend.service) ? backend.service : {};
        const serviceName =
          typeof svc.name === 'string'
            ? svc.name
            : typeof backend.serviceName === 'string'
              ? backend.serviceName
              : '—';
        const portObj = isRecord(svc.port) ? svc.port : {};
        const servicePort =
          portObj.number !== undefined
            ? String(portObj.number)
            : typeof portObj.name === 'string'
              ? portObj.name
              : backend.servicePort !== undefined
                ? String(backend.servicePort)
                : '—';
        const link = `http://${host}${path}`;
        rulesStrList.push(`${link} → ${serviceName}:${servicePort}`);
      });
    });
  }

  if (rulesStrList.length === 0 && isRecord(spec.defaultBackend)) {
    const db = spec.defaultBackend;
    const svc = isRecord(db.service) ? db.service : {};
    const serviceName =
      typeof svc.name === 'string'
        ? svc.name
        : typeof db.serviceName === 'string'
          ? db.serviceName
          : '—';
    const portObj = isRecord(svc.port) ? svc.port : {};
    const servicePort =
      portObj.number !== undefined
        ? String(portObj.number)
        : typeof portObj.name === 'string'
          ? portObj.name
          : db.servicePort !== undefined
            ? String(db.servicePort)
            : '—';
    rulesStrList.push(`http://*/* → ${serviceName}:${servicePort}`);
  }

  return rulesStrList.join(', ') || '—';
}

export interface ExtractedHpaMetric {
  name: string;
  current: string;
  target: string;
}

export function formatHpaMetrics(spec: unknown, status: unknown): ExtractedHpaMetric[] {
  const metricsList: ExtractedHpaMetric[] = [];
  if (!isRecord(spec)) return metricsList;

  if (typeof spec.targetCPUUtilizationPercentage === 'number') {
    const currentVal =
      isRecord(status) && typeof status.currentCPUUtilizationPercentage === 'number'
        ? `${status.currentCPUUtilizationPercentage}%`
        : 'unknown';
    metricsList.push({
      name: 'Resource cpu on Pods',
      current: currentVal,
      target: `${spec.targetCPUUtilizationPercentage}%`
    });
  }

  const specMetrics = Array.isArray(spec.metrics) ? spec.metrics.filter(isRecord) : [];
  const statusMetrics =
    isRecord(status) && Array.isArray(status.currentMetrics)
      ? status.currentMetrics.filter(isRecord)
      : [];

  specMetrics.forEach(m => {
    if (m.type === 'Resource' && isRecord(m.resource)) {
      const resName = typeof m.resource.name === 'string' ? m.resource.name : '';
      let targetVal = '—';
      if (isRecord(m.resource.target)) {
        if (
          m.resource.target.type === 'Utilization' &&
          typeof m.resource.target.averageUtilization === 'number'
        ) {
          targetVal = `${m.resource.target.averageUtilization}%`;
        } else if (
          m.resource.target.type === 'AverageValue' &&
          m.resource.target.averageValue !== undefined
        ) {
          targetVal = String(m.resource.target.averageValue);
        }
      }

      let currentVal = 'unknown';
      const matchingStatus = statusMetrics.find(
        sm => sm.type === 'Resource' && isRecord(sm.resource) && sm.resource.name === resName
      );
      if (
        matchingStatus &&
        isRecord(matchingStatus.resource) &&
        isRecord(matchingStatus.resource.current)
      ) {
        const curr = matchingStatus.resource.current;
        if (typeof curr.averageUtilization === 'number') {
          currentVal = `${curr.averageUtilization}%`;
        } else if (curr.averageValue !== undefined) {
          currentVal = String(curr.averageValue);
        }
      }

      metricsList.push({
        name: `Resource ${resName} on Pods`,
        current: currentVal,
        target: targetVal
      });
    }
  });

  return metricsList;
}

export function formatHpaStatusText(status: unknown): string {
  if (!isRecord(status) || !Array.isArray(status.conditions)) return '—';
  const trueCond = status.conditions.filter(isRecord).find(c => c.status === 'True');
  return trueCond && typeof trueCond.type === 'string' ? trueCond.type : '—';
}
