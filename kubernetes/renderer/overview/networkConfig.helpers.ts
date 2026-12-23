import { isRecord } from '@shared/utils/guards';
import { formatKubeTime } from '../kubeTime';
import { hasOffset, resolveZone } from '@host/renderer/time';

export function formatAge(creationTimestamp: string, now: number): string {
  if (!creationTimestamp) return '-';
  const created = new Date(creationTimestamp).getTime();
  if (Number.isNaN(created)) return '-';
  const diff = now - created;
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

export function formatCreated(timestamp: unknown, now: number, zone?: string): string {
  if (typeof timestamp !== 'string' || !timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  const age = formatAge(timestamp, now);
  const createdTime = hasOffset(timestamp)
    ? formatKubeTime(timestamp, zone ?? resolveZone('system'))
    : date.toLocaleString();
  return `${age} ago (${createdTime})`;
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function utf8Length(str: string): number {
  return new TextEncoder().encode(str).length;
}

export function base64Bytes(b64: string): number {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function parseK8sQuantity(val: string): number {
  if (!val) return 0;
  const v = val.trim();
  if (v.endsWith('m')) return parseFloat(v.slice(0, -1)) / 1000;
  if (v.endsWith('Ki')) return parseFloat(v.slice(0, -2)) * 1024;
  if (v.endsWith('Mi')) return parseFloat(v.slice(0, -2)) * 1024 * 1024;
  if (v.endsWith('Gi')) return parseFloat(v.slice(0, -2)) * 1024 * 1024 * 1024;
  if (v.endsWith('Ti')) return parseFloat(v.slice(0, -2)) * 1024 * 1024 * 1024 * 1024;
  if (v.endsWith('k')) return parseFloat(v.slice(0, -1)) * 1000;
  if (v.endsWith('M')) return parseFloat(v.slice(0, -1)) * 1000 * 1000;
  if (v.endsWith('G')) return parseFloat(v.slice(0, -1)) * 1000 * 1000 * 1000;
  return parseFloat(v) || 0;
}

export function parseWebhookSelector(sel: unknown): string {
  if (!isRecord(sel)) return '—';
  const exprs = Array.isArray(sel.matchExpressions) ? sel.matchExpressions.filter(isRecord) : [];
  const labels = isRecord(sel.matchLabels) ? sel.matchLabels : {};
  if (exprs.length === 0 && Object.keys(labels).length === 0) return '—';

  const parts: string[] = [];
  if (exprs.length > 0) {
    parts.push(
      `Match Expressions: ${exprs
        .map(
          e =>
            `${e.key ?? ''} ${e.operator ?? ''} [${Array.isArray(e.values) ? e.values.join(',') : ''}]`
        )
        .join(', ')}`
    );
  }
  if (Object.keys(labels).length > 0) {
    parts.push(
      `Match Labels: ${Object.entries(labels)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ')}`
    );
  }
  return parts.join('; ');
}

export function parseNetworkPolicyPeers(peers: unknown): string {
  if (!Array.isArray(peers) || peers.length === 0) return 'All sources allowed';
  const descs: string[] = [];
  peers.filter(isRecord).forEach(peer => {
    const peerParts: string[] = [];
    if (isRecord(peer.ipBlock) && typeof peer.ipBlock.cidr === 'string') {
      let ipStr = `cidr: ${peer.ipBlock.cidr}`;
      if (Array.isArray(peer.ipBlock.except) && peer.ipBlock.except.length > 0) {
        ipStr += `, except: ${peer.ipBlock.except.join(', ')}`;
      }
      peerParts.push(`ipBlock (${ipStr})`);
    }
    if (isRecord(peer.namespaceSelector) && isRecord(peer.namespaceSelector.matchLabels)) {
      const nsLabels = Object.entries(peer.namespaceSelector.matchLabels)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ');
      peerParts.push(`namespaceSelector (${nsLabels})`);
    }
    if (isRecord(peer.podSelector) && isRecord(peer.podSelector.matchLabels)) {
      const podLabels = Object.entries(peer.podSelector.matchLabels)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ');
      peerParts.push(`podSelector (${podLabels})`);
    }
    if (peerParts.length > 0) {
      descs.push(peerParts.join(' & '));
    }
  });
  return descs.join('; ') || 'All sources allowed';
}

export function parseNetworkPolicyEgressPeers(peers: unknown): string {
  if (!Array.isArray(peers) || peers.length === 0) return 'All targets allowed';
  const descs: string[] = [];
  peers.filter(isRecord).forEach(peer => {
    const peerParts: string[] = [];
    if (isRecord(peer.ipBlock) && typeof peer.ipBlock.cidr === 'string') {
      let ipStr = `cidr: ${peer.ipBlock.cidr}`;
      if (Array.isArray(peer.ipBlock.except) && peer.ipBlock.except.length > 0) {
        ipStr += `, except: ${peer.ipBlock.except.join(', ')}`;
      }
      peerParts.push(`ipBlock (${ipStr})`);
    }
    if (isRecord(peer.namespaceSelector) && isRecord(peer.namespaceSelector.matchLabels)) {
      const nsLabels = Object.entries(peer.namespaceSelector.matchLabels)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ');
      peerParts.push(`namespaceSelector (${nsLabels})`);
    }
    if (isRecord(peer.podSelector) && isRecord(peer.podSelector.matchLabels)) {
      const podLabels = Object.entries(peer.podSelector.matchLabels)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(', ');
      peerParts.push(`podSelector (${podLabels})`);
    }
    if (peerParts.length > 0) {
      descs.push(peerParts.join(' & '));
    }
  });
  return descs.join('; ') || 'All targets allowed';
}

export function parseNetworkPolicyPorts(ports: unknown): string {
  if (!Array.isArray(ports) || ports.length === 0) return 'All Ports';
  const parts = ports
    .filter(isRecord)
    .map(
      p =>
        `${p.port !== undefined ? String(p.port) : 'All'}/${typeof p.protocol === 'string' ? p.protocol : 'TCP'}`
    );
  return parts.join(', ') || 'All Ports';
}

export interface HpaMetricRow {
  type: string;
  name: string;
  current: string;
  target: string;
}

export function extractHpaMetrics(spec: unknown, status: unknown): HpaMetricRow[] {
  const result: HpaMetricRow[] = [];
  if (!isRecord(spec)) return result;

  // v1 fallback
  if (typeof spec.targetCPUUtilizationPercentage === 'number') {
    const currentVal =
      isRecord(status) && typeof status.currentCPUUtilizationPercentage === 'number'
        ? `${status.currentCPUUtilizationPercentage}%`
        : '—';
    result.push({
      type: 'Resource',
      name: 'cpu',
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
    const type = typeof m.type === 'string' ? m.type : 'Resource';

    if (type === 'Resource' && isRecord(m.resource)) {
      const resName = typeof m.resource.name === 'string' ? m.resource.name : '—';
      let targetVal = '—';
      if (isRecord(m.resource.target)) {
        if (
          m.resource.target.type === 'Utilization' &&
          typeof m.resource.target.averageUtilization === 'number'
        ) {
          targetVal = `${m.resource.target.averageUtilization}%`;
        } else if (m.resource.target.averageValue !== undefined) {
          targetVal = String(m.resource.target.averageValue);
        } else if (m.resource.target.value !== undefined) {
          targetVal = String(m.resource.target.value);
        }
      }

      let currentVal = '—';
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
        } else if (curr.value !== undefined) {
          currentVal = String(curr.value);
        }
      }

      result.push({
        type: 'Resource',
        name: resName,
        current: currentVal,
        target: targetVal
      });
    } else if (type === 'ContainerResource' && isRecord(m.containerResource)) {
      const cName =
        typeof m.containerResource.container === 'string' ? m.containerResource.container : '';
      const rName = typeof m.containerResource.name === 'string' ? m.containerResource.name : '';
      const fullName = cName ? `${cName}/${rName}` : rName;

      let targetVal = '—';
      if (isRecord(m.containerResource.target)) {
        if (
          m.containerResource.target.type === 'Utilization' &&
          typeof m.containerResource.target.averageUtilization === 'number'
        ) {
          targetVal = `${m.containerResource.target.averageUtilization}%`;
        } else if (m.containerResource.target.averageValue !== undefined) {
          targetVal = String(m.containerResource.target.averageValue);
        } else if (m.containerResource.target.value !== undefined) {
          targetVal = String(m.containerResource.target.value);
        }
      }

      let currentVal = '—';
      const matchingStatus = statusMetrics.find(
        sm =>
          sm.type === 'ContainerResource' &&
          isRecord(sm.containerResource) &&
          sm.containerResource.container === cName &&
          sm.containerResource.name === rName
      );
      if (
        matchingStatus &&
        isRecord(matchingStatus.containerResource) &&
        isRecord(matchingStatus.containerResource.current)
      ) {
        const curr = matchingStatus.containerResource.current;
        if (typeof curr.averageUtilization === 'number') {
          currentVal = `${curr.averageUtilization}%`;
        } else if (curr.averageValue !== undefined) {
          currentVal = String(curr.averageValue);
        } else if (curr.value !== undefined) {
          currentVal = String(curr.value);
        }
      }

      result.push({
        type: 'ContainerResource',
        name: fullName,
        current: currentVal,
        target: targetVal
      });
    } else if (type === 'Pods' && isRecord(m.pods)) {
      const metricObj = isRecord(m.pods.metric) ? m.pods.metric : {};
      const metricName = typeof metricObj.name === 'string' ? metricObj.name : '—';
      const targetObj = isRecord(m.pods.target) ? m.pods.target : {};
      const targetVal = targetObj.averageValue !== undefined ? String(targetObj.averageValue) : '—';

      let currentVal = '—';
      const matchingStatus = statusMetrics.find(
        sm =>
          sm.type === 'Pods' &&
          isRecord(sm.pods) &&
          isRecord(sm.pods.metric) &&
          sm.pods.metric.name === metricName
      );
      if (
        matchingStatus &&
        isRecord(matchingStatus.pods) &&
        isRecord(matchingStatus.pods.current)
      ) {
        const curr = matchingStatus.pods.current;
        if (curr.averageValue !== undefined) {
          currentVal = String(curr.averageValue);
        }
      }

      result.push({
        type: 'Pods',
        name: metricName,
        current: currentVal,
        target: targetVal
      });
    } else if (type === 'Object' && isRecord(m.object)) {
      const metricObj = isRecord(m.object.metric) ? m.object.metric : {};
      const metricName = typeof metricObj.name === 'string' ? metricObj.name : '—';
      const targetObj = isRecord(m.object.target) ? m.object.target : {};
      const targetVal =
        targetObj.value !== undefined
          ? String(targetObj.value)
          : targetObj.averageValue !== undefined
            ? String(targetObj.averageValue)
            : '—';

      let currentVal = '—';
      const matchingStatus = statusMetrics.find(
        sm =>
          sm.type === 'Object' &&
          isRecord(sm.object) &&
          isRecord(sm.object.metric) &&
          sm.object.metric.name === metricName
      );
      if (
        matchingStatus &&
        isRecord(matchingStatus.object) &&
        isRecord(matchingStatus.object.current)
      ) {
        const curr = matchingStatus.object.current;
        if (curr.value !== undefined) {
          currentVal = String(curr.value);
        } else if (curr.averageValue !== undefined) {
          currentVal = String(curr.averageValue);
        }
      }

      result.push({
        type: 'Object',
        name: metricName,
        current: currentVal,
        target: targetVal
      });
    } else if (type === 'External' && isRecord(m.external)) {
      const metricObj = isRecord(m.external.metric) ? m.external.metric : {};
      const metricName = typeof metricObj.name === 'string' ? metricObj.name : '—';
      const targetObj = isRecord(m.external.target) ? m.external.target : {};
      const targetVal =
        targetObj.value !== undefined
          ? String(targetObj.value)
          : targetObj.averageValue !== undefined
            ? String(targetObj.averageValue)
            : '—';

      let currentVal = '—';
      const matchingStatus = statusMetrics.find(
        sm =>
          sm.type === 'External' &&
          isRecord(sm.external) &&
          isRecord(sm.external.metric) &&
          sm.external.metric.name === metricName
      );
      if (
        matchingStatus &&
        isRecord(matchingStatus.external) &&
        isRecord(matchingStatus.external.current)
      ) {
        const curr = matchingStatus.external.current;
        if (curr.value !== undefined) {
          currentVal = String(curr.value);
        } else if (curr.averageValue !== undefined) {
          currentVal = String(curr.averageValue);
        }
      }

      result.push({
        type: 'External',
        name: metricName,
        current: currentVal,
        target: targetVal
      });
    }
  });

  return result;
}
