import type { DialectId } from '@shared/types/connection.types';
import { isRecord } from '@shared/utils/guards';

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** A port of a Service or pod that a database connection could be pointed at. */
export interface DatabaseTarget {
  /** The port as the tunnel names it: the Service's port, or the container's, by name when it has one. */
  port: number | string;
  number: number;
  label: string;
  /** The database it is the well-known port of, when it is. */
  dialect?: DialectId;
}

interface TunnelDatabase {
  dialect: DialectId;
  label: string;
  port: number;
}

/**
 * The databases whose connections can go through a tunnel, with their default ports. A list, because a dialect's package
 * loads only when it is first used: until then its capabilities cannot be asked here. `openAsDatabase.host.test.ts`
 * compares it with them.
 */
export const TUNNEL_DATABASES: readonly TunnelDatabase[] = [
  { dialect: 'postgresql', label: 'PostgreSQL', port: 5432 },
  { dialect: 'mysql', label: 'MySQL', port: 3306 },
  { dialect: 'mssql', label: 'SQL Server', port: 1433 },
  { dialect: 'mongodb', label: 'MongoDB', port: 27017 },
  { dialect: 'redis', label: 'Redis', port: 6379 }
];

/** The ports of a Service or pod (its JSON), for "Open as database…". */
export function databaseTargets(object: unknown): DatabaseTarget[] {
  if (!isRecord(object) || !isRecord(object.spec)) return [];
  const spec = object.spec;
  const raw =
    object.kind === 'Service'
      ? list(spec.ports).filter(isRecord)
      : list(spec.containers)
          .filter(isRecord)
          .flatMap(c =>
            list(c.ports)
              .filter(isRecord)
              .map(p => ({ name: p.name, port: p.containerPort, protocol: p.protocol }))
          );
  const targets: DatabaseTarget[] = [];
  for (const p of raw) {
    if (typeof p.port !== 'number' || (p.protocol && p.protocol !== 'TCP')) continue;
    const name = typeof p.name === 'string' && p.name ? p.name : undefined;
    targets.push({
      port: object.kind === 'Service' ? p.port : (name ?? p.port),
      number: p.port,
      label: name ? `${name} (${p.port})` : String(p.port),
      dialect: TUNNEL_DATABASES.find(d => d.port === p.port)?.dialect
    });
  }
  return targets;
}
