import { kubeApi } from './kube.api';
import { newConnectionOfKind } from '@host/renderer/uiState';
import { hostDialogs } from '@host/renderer/dialogs';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import { databaseTargets, type DatabaseTarget } from './databaseTargets';
import { errorMessage } from '@shared/utils/errors';

/** Services and pods can be a database's address. */
export const canOpenAsDatabase = (ref: Pick<KubeObjectRef, 'group' | 'resource'>): boolean =>
  ref.group === '' && (ref.resource === 'services' || ref.resource === 'pods');

const DIALECTS = [
  { value: 'postgresql', label: 'PostgreSQL' },
  { value: 'mysql', label: 'MySQL' },
  { value: 'mssql', label: 'SQL Server' }
];

/**
 * Start a database connection that reaches this Service or pod through the cluster: pick its port, and which kind
 * of database it is when the port does not say, then open the connection dialog with the tunnel filled in.
 */
export async function openAsDatabase(clusterId: string, ref: KubeObjectRef): Promise<void> {
  const dialogs = hostDialogs;
  let object: unknown;
  try {
    object = JSON.parse(await kubeApi.object({ id: clusterId, ref, format: 'json' }));
  } catch (err) {
    await dialogs.alert({ title: 'Could not read it', message: errorMessage(err) });
    return;
  }
  const targets = databaseTargets(object);
  if (targets.length === 0) {
    await dialogs.alert({
      title: 'Nothing to connect to',
      message: `${ref.name} publishes no TCP port.`
    });
    return;
  }
  let target = targets[0];
  if (targets.length > 1) {
    const chosen = await dialogs.select({
      title: `Open ${ref.name} as a database`,
      message: 'Which port is the database on?',
      options: targets.map((t, i) => ({
        value: String(i),
        label: t.dialect ? `${t.label} — ${t.dialect}` : t.label
      })),
      confirmText: 'Continue'
    });
    if (chosen === null) return;
    target = targets[Number(chosen)];
  }
  let dialect: DatabaseTarget['dialect'] = target.dialect;
  if (!dialect) {
    const chosen = await dialogs.select({
      title: `Open ${ref.name} as a database`,
      message: `Which database is on port ${target.number}?`,
      options: DIALECTS,
      confirmText: 'Continue'
    });
    if (chosen === null) return;
    dialect = chosen as DatabaseTarget['dialect'];
  }
  const service = ref.resource === 'services';
  newConnectionOfKind(dialect, {
    // The database's name as the cluster knows it: what TLS checks.
    host: service ? `${ref.name}.${ref.namespace}.svc` : ref.name,
    port: target.number,
    kubeTunnel: {
      clusterId,
      namespace: ref.namespace ?? '',
      kind: service ? 'service' : 'pod',
      name: ref.name,
      port: target.port
    }
  });
}
