import { describe, expect, it } from 'vitest';
import { mongoCore } from './index';

describe('mongoCore', () => {
  it('has collections and views and nothing else of a table-shaped database', () => {
    const { entities, managesOwnTables, supportsRelations } = mongoCore.caps.schema;
    expect(Object.entries(entities).filter(([, isOn]) => isOn)).toEqual([
      ['tables', true],
      ['views', true]
    ]);
    expect(managesOwnTables).toBe(true);
    expect(supportsRelations).toBe(false);
  });

  it('turns every surface that writes SQL off', () => {
    const { tableEditor, sqlSyntax, export: exports, queryExecution, connection } = mongoCore.caps;
    expect(tableEditor.supported).toBe(false);
    expect(sqlSyntax.supportsSqlFileExecution).toBe(false);
    expect(exports.supportsSchemaExport).toBe(false);
    expect(exports.supportsBackup).toBe(false);
    expect(exports.supportsDatabaseCreate).toBe(false);
    expect(connection.supportsServerStats).toBe(false);
    expect(queryExecution).toMatchObject({
      rowModel: 'none',
      queryModes: ['mongo'],
      queryPlan: { kind: 'none' }
    });
  });

  it('asks for a login unless a certificate is one', () => {
    const { credentials } = mongoCore.caps.connection;
    expect(credentials({})).toEqual({ user: 'optional', passwordless: false });
    expect(credentials({ mongoOptions: { authMechanism: 'MONGODB-X509' } })).toEqual({
      user: 'none',
      passwordless: true
    });
  });

  it('lets only reads run as a read, and judges no other language', () => {
    const allowed = (query: string) => mongoCore.readOnlyGuard?.(query, 'mongo')?.allowed;
    expect(allowed('db.orders.find()')).toBe(true);
    expect(allowed('db.orders.drop()')).toBe(false);
    expect(allowed('SELECT 1')).toBe(false);
    expect(mongoCore.readOnlyGuard?.('db.orders.find()', 'sql')).toBeUndefined();
  });

  it('keeps passwords out of history and logs', () => {
    const query = 'db.runCommand({ createUser: "b", pwd: "s3cret", roles: [] })';
    expect(mongoCore.redactQuery?.(query, 'mongo')).not.toContain('s3cret');
  });
});
