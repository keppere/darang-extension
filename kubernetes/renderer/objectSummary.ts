import { formatKubeTime, kubeTimeTitle } from './kubeTime';
import { resolveZone } from '@host/renderer/time';

/** What the overview of an object says, as plain sections the tab draws. */
export interface SummaryRow {
  label: string;
  value: string;
  /** Drawn in a monospace face: names, images, addresses. */
  mono?: boolean;
  title?: string;
}

export interface ObjectSummary {
  /** `Running`, `3/3 available`: the one-line state, when the object has one. */
  state?: { text: string; tone: 'ok' | 'warn' | 'error' | 'neutral' };
  rows: SummaryRow[];
  labels: Array<[string, string]>;
  conditions: Array<{
    type: string;
    status: string;
    reason?: string;
    message?: string;
    lastTransitionTime?: string;
  }>;
  /** A Secret's keys, never its values. */
  secretKeys?: string[];
  owners: Array<{ kind: string; name: string }>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string | undefined =>
  typeof v === 'string'
    ? v
    : typeof v === 'number' || typeof v === 'boolean'
      ? String(v)
      : undefined;
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
/** The bytes a base64 text decodes to, padding not counted. */
const base64Bytes = (text: string): number =>
  Math.floor((text.length * 3) / 4) - (text.match(/=+$/)?.[0].length ?? 0);
/** The UTF-8 size of a string (the renderer has no Buffer). */
const utf8Length = (text: string): number => new TextEncoder().encode(text).length;

function containerImages(spec: unknown): string[] {
  const containers = isObj(spec) ? list(spec.containers) : [];
  return containers.filter(isObj).map(c => `${str(c.name) ?? ''}: ${str(c.image) ?? ''}`);
}

/** A label selector as `kubectl describe` writes it: `app=web,tier=api`, plus expressions as `key in (a,b)`. */
function selectorText(selector: unknown): string | undefined {
  if (!isObj(selector)) return undefined;
  const parts = Object.entries(isObj(selector.matchLabels) ? selector.matchLabels : {}).map(
    ([k, v]) => `${k}=${String(v)}`
  );
  for (const e of list(selector.matchExpressions).filter(isObj)) {
    const values = list(e.values).map(String).join(',');
    const op = str(e.operator) ?? '';
    parts.push(
      op === 'Exists'
        ? (str(e.key) ?? '')
        : op === 'DoesNotExist'
          ? `!${str(e.key) ?? ''}`
          : `${str(e.key) ?? ''} ${op === 'NotIn' ? 'notin' : 'in'} (${values})`
    );
  }
  return parts.join(', ') || undefined;
}

/** How many bytes a ConfigMap value takes, in words. */
function sizeText(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KiB`;
}

/**
 * The parts of an object worth reading before its YAML: who it is, its state, what the kind adds (a Pod's
 * containers, a Service's ports), its conditions and owners. Works on any object; the kinds it knows only add.
 */
export function summarizeObject(object: unknown, zone?: string): ObjectSummary {
  const out: ObjectSummary = { rows: [], labels: [], conditions: [], owners: [] };
  if (!isObj(object)) return out;
  const metadata = isObj(object.metadata) ? object.metadata : {};
  const spec = isObj(object.spec) ? object.spec : {};
  const status = isObj(object.status) ? object.status : {};
  const kind = str(object.kind) ?? '';
  const add = (label: string, value: string | undefined, mono = false) => {
    if (value !== undefined && value !== '')
      out.rows.push({ label, value, ...(mono ? { mono } : {}) });
  };

  const effectiveZone = resolveZone(zone ?? 'system');
  const createdRaw = str(metadata.creationTimestamp);
  const createdFormatted = createdRaw ? formatKubeTime(createdRaw, effectiveZone) : undefined;
  const createdTitle = createdRaw ? kubeTimeTitle(createdRaw, effectiveZone) : undefined;

  add('Namespace', str(metadata.namespace));
  if (createdFormatted !== undefined && createdFormatted !== '') {
    out.rows.push({
      label: 'Created',
      value: createdFormatted,
      ...(createdTitle ? { title: createdTitle } : {})
    });
  }
  add('UID', str(metadata.uid), true);

  out.labels = Object.entries(isObj(metadata.labels) ? metadata.labels : {}).map(([k, v]) => [
    k,
    String(v)
  ]);
  out.owners = list(metadata.ownerReferences)
    .filter(isObj)
    .map(o => ({ kind: str(o.kind) ?? '', name: str(o.name) ?? '' }));
  out.conditions = list(status.conditions)
    .filter(isObj)
    .map(c => ({
      type: str(c.type) ?? '',
      status: str(c.status) ?? '',
      ...(str(c.reason) ? { reason: str(c.reason) } : {}),
      ...(str(c.message) ? { message: str(c.message) } : {}),
      ...(str(c.lastTransitionTime) ? { lastTransitionTime: str(c.lastTransitionTime) } : {})
    }));

  switch (kind) {
    case 'Pod': {
      const phase = str(status.phase);
      const statuses = list(status.containerStatuses).filter(isObj);
      const ready = statuses.filter(c => c.ready === true).length;
      const waiting = statuses
        .map(c =>
          isObj(c.state) && isObj(c.state.waiting) ? str(c.state.waiting.reason) : undefined
        )
        .find(Boolean);
      const restarts = statuses.reduce(
        (sum, c) => sum + (typeof c.restartCount === 'number' ? c.restartCount : 0),
        0
      );
      out.state = {
        text: waiting ?? phase ?? 'Unknown',
        // Starting up is not failing: only the waiting reasons that mean trouble are errors.
        tone: waiting
          ? /^(ContainerCreating|PodInitializing)$/.test(waiting)
            ? 'warn'
            : 'error'
          : phase === 'Running' || phase === 'Succeeded'
            ? 'ok'
            : phase === 'Failed'
              ? 'error'
              : 'warn'
      };
      add('Node', str(spec.nodeName), true);
      add('Pod IP', str(status.podIP), true);
      add('Ready', statuses.length ? `${ready}/${statuses.length} containers` : undefined);
      add('Restarts', String(restarts));
      containerImages(spec).forEach((image, index) =>
        add(index === 0 ? 'Containers' : '', image, true)
      );
      break;
    }
    case 'Deployment':
    case 'StatefulSet': {
      const wanted = typeof spec.replicas === 'number' ? spec.replicas : 1;
      const ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
      out.state = {
        text: `${ready}/${wanted} ready`,
        tone: ready >= wanted ? 'ok' : ready === 0 ? 'error' : 'warn'
      };
      add('Replicas', String(wanted));
      add(
        'Pods',
        `${num(status.replicas)} total · ${ready} ready · ${num(status.availableReplicas)} available · ${num(status.updatedReplicas)} up to date`
      );
      add('Selector', selectorText(spec.selector), true);
      add(
        'Strategy',
        isObj(spec.strategy)
          ? str(spec.strategy.type)
          : str(
              spec.updateStrategy && isObj(spec.updateStrategy)
                ? spec.updateStrategy.type
                : undefined
            )
      );
      const template = isObj(spec.template) ? spec.template : {};
      containerImages(template.spec).forEach((image, index) =>
        add(index === 0 ? 'Containers' : '', image, true)
      );
      break;
    }
    case 'DaemonSet': {
      const wanted =
        typeof status.desiredNumberScheduled === 'number' ? status.desiredNumberScheduled : 0;
      const ready = typeof status.numberReady === 'number' ? status.numberReady : 0;
      out.state = { text: `${ready}/${wanted} ready`, tone: ready >= wanted ? 'ok' : 'warn' };
      add('Selector', selectorText(spec.selector), true);
      break;
    }
    case 'ReplicaSet': {
      const wanted = typeof spec.replicas === 'number' ? spec.replicas : 1;
      const ready = num(status.readyReplicas);
      out.state = {
        text: `${ready}/${wanted} ready`,
        tone: ready >= wanted ? 'ok' : ready === 0 ? 'error' : 'warn'
      };
      add('Selector', selectorText(spec.selector), true);
      break;
    }
    case 'ConfigMap': {
      // The keys and how big each value is; the values themselves are in the YAML.
      const data = isObj(object.data) ? object.data : {};
      for (const key of Object.keys(data).sort()) {
        add('Key', `${key} · ${sizeText(utf8Length(String(data[key])))}`, true);
      }
      const binary = isObj(object.binaryData) ? object.binaryData : {};
      for (const key of Object.keys(binary).sort()) {
        add('Key', `${key} · binary, ${sizeText(base64Bytes(String(binary[key])))}`, true);
      }
      break;
    }
    case 'Service': {
      add('Type', str(spec.type));
      add('Cluster IP', str(spec.clusterIP), true);
      for (const port of list(spec.ports).filter(isObj)) {
        add(
          'Port',
          `${str(port.name) ? `${str(port.name)} ` : ''}${str(port.port)}→${str(port.targetPort) ?? str(port.port)}/${str(port.protocol) ?? 'TCP'}`,
          true
        );
      }
      break;
    }
    case 'Node': {
      const ready = out.conditions.find(c => c.type === 'Ready');
      out.state = {
        text: ready?.status === 'True' ? 'Ready' : 'Not ready',
        tone: ready?.status === 'True' ? 'ok' : 'error'
      };
      const info = isObj(status.nodeInfo) ? status.nodeInfo : {};
      add('Kubelet', str(info.kubeletVersion));
      add('OS', str(info.osImage));
      add('Runtime', str(info.containerRuntimeVersion), true);
      break;
    }
    case 'Secret': {
      add('Type', str(object.type));
      // Values arrive redacted; only the names are real.
      out.secretKeys = Object.keys(isObj(object.data) ? object.data : {}).sort();
      break;
    }
    case 'PersistentVolumeClaim': {
      const phase = str(status.phase);
      out.state = { text: phase ?? 'Unknown', tone: phase === 'Bound' ? 'ok' : 'warn' };
      add('Storage class', str(spec.storageClassName));
      add('Volume', str(spec.volumeName), true);
      break;
    }
    case 'Job': {
      const succeeded = typeof status.succeeded === 'number' ? status.succeeded : 0;
      const failed = typeof status.failed === 'number' ? status.failed : 0;
      out.state = {
        text: failed ? `${failed} failed` : `${succeeded} succeeded`,
        tone: failed ? 'error' : 'ok'
      };
      break;
    }
    default:
      break;
  }
  return out;
}
