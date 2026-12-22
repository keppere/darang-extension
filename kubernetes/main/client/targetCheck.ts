import type {
  KubeForwardPair,
  KubeForwardTarget,
  KubeTunnelTarget
} from '@ext/kubernetes/shared/types';
import { KubeApiError } from './errors';

const DNS = /^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$/;
/** An IANA service name: at most 15 characters and at least one letter (all digits is a number). */
const PORT_NAME = /^(?=[a-z0-9-]*[a-z])[a-z0-9]([-a-z0-9]{0,13}[a-z0-9])?$/;

/** A port as typed: digits are the number, anything else is a name. */
export const asPort = (port: string | number): string | number =>
  typeof port === 'string' && /^\d+$/.test(port.trim()) ? Number(port.trim()) : port;

export function checkTarget(target: KubeTunnelTarget): void {
  if (!DNS.test(target.namespace ?? '') || !DNS.test(target.name ?? '')) {
    throw new KubeApiError('Choose the Service or pod to reach.');
  }
  if (target.kind !== 'service' && target.kind !== 'pod') {
    throw new KubeApiError('A tunnel goes to a Service or a pod.');
  }
  const port = asPort(target.port);
  const valid =
    typeof port === 'number'
      ? Number.isInteger(port) && port >= 1 && port <= 65535
      : typeof port === 'string' && PORT_NAME.test(port);
  if (!valid) throw new KubeApiError(`${String(port)} is not a port.`);
}

const MAX_PAIRS = 16;

/** The same rules as for a tunnel, plus the ports of the pairs. */
export function checkForward(target: KubeForwardTarget, pairs: KubeForwardPair[]): void {
  if (!Array.isArray(pairs) || pairs.length === 0)
    throw new KubeApiError('Choose a port to forward.');
  if (pairs.length > MAX_PAIRS) throw new KubeApiError(`At most ${MAX_PAIRS} ports at once.`);
  const locals = new Set<number>();
  for (const pair of pairs) {
    if (!Number.isInteger(pair.local) || pair.local < 0 || pair.local > 65535) {
      throw new KubeApiError(`${String(pair.local)} is not a local port.`);
    }
    if (pair.local !== 0 && locals.has(pair.local)) {
      throw new KubeApiError(`Local port ${pair.local} is used twice.`);
    }
    locals.add(pair.local);
    checkTarget({ ...target, port: pair.remote });
  }
}
