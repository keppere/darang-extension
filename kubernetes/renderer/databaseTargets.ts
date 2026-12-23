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

const WELL_KNOWN: Record<number, DatabaseTarget['dialect']> = {
  5432: 'postgresql',
  3306: 'mysql',
  1433: 'mssql'
};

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
      dialect: WELL_KNOWN[p.port]
    });
  }
  return targets;
}
