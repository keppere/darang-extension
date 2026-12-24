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
    expect(exports.supportsDatabaseDrop).toBe(true);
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

  it('lets nothing run as a read while no query is understood', () => {
    expect(mongoCore.readOnlyGuard?.('db.orders.find()', 'mongo')).toMatchObject({
      allowed: false
    });
  });
});
