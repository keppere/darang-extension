import { describe, expect, it } from 'vitest';
import { databaseTargets } from './databaseTargets';

describe('databaseTargets', () => {
  it("lists a Service's TCP ports, naming the database a well-known one is", () => {
    expect(
      databaseTargets({
        kind: 'Service',
        spec: {
          ports: [
            { name: 'sql', port: 5432, targetPort: 'postgres' },
            { port: 9187 },
            { name: 'dns', port: 53, protocol: 'UDP' }
          ]
        }
      })
    ).toEqual([
      { port: 5432, number: 5432, label: 'sql (5432)', dialect: 'postgresql' },
      { port: 9187, number: 9187, label: '9187', dialect: undefined }
    ]);
  });

  it("lists a pod's container ports, by name when they have one", () => {
    expect(
      databaseTargets({
        kind: 'Pod',
        spec: {
          containers: [
            { name: 'db', ports: [{ name: 'mysql', containerPort: 3306 }] },
            { name: 'agent', ports: [{ containerPort: 1433 }] }
          ]
        }
      })
    ).toEqual([
      { port: 'mysql', number: 3306, label: 'mysql (3306)', dialect: 'mysql' },
      { port: 1433, number: 1433, label: '1433', dialect: 'mssql' }
    ]);
  });

  it('names MongoDB and Redis by their ports', () => {
    const ports = [{ port: 27017 }, { port: 6379 }];
    const targets = databaseTargets({ kind: 'Service', spec: { ports } });
    expect(targets.map(t => t.dialect)).toEqual(['mongodb', 'redis']);
  });

  it('has nothing for what publishes no port, or is not an object', () => {
    expect(databaseTargets({ kind: 'Service', spec: {} })).toEqual([]);
    expect(databaseTargets({ kind: 'Pod', spec: { containers: [{ name: 'x' }] } })).toEqual([]);
    expect(databaseTargets(null)).toEqual([]);
  });
});
