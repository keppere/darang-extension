import type { WorkerTunnelOpener } from '@host/shared/dbTunnels';
import { isRecord } from '@shared/utils/guards';
import { openDbTunnel, type DbTunnelSpec } from './dbTunnel';
import { explainLostTunnel } from './dbTunnelErrors';

/** The shape main's SSH provider sends; it crossed into the DB worker as a structured clone. */
function isDbTunnelSpec(spec: unknown): spec is DbTunnelSpec {
  if (!isRecord(spec) || !Array.isArray(spec.chain) || !isRecord(spec.known)) return false;
  const target = spec.target;
  return isRecord(target) && typeof target.host === 'string' && typeof target.port === 'number';
}

/** The DB worker's SSH tunnel: it dials the chain itself, so the SSH credentials never reach `config`. */
export const openWorkerTunnel: WorkerTunnelOpener = async spec => {
  if (!isDbTunnelSpec(spec)) throw new Error('SSH tunnel: the request from the app was malformed.');
  const tunnel = await openDbTunnel(spec);
  // The SSH host the tunnel ends at, for messages to the user.
  const hostName = spec.chain.at(-1)?.name ?? '';
  return {
    socketPath: tunnel.socketPath,
    close: () => tunnel.close(),
    explainFailure: err => explainLostTunnel(err, tunnel, hostName)
  };
};
