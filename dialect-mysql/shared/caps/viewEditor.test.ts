import { describe, expect, it } from 'vitest';
import { mysqlViewEditorCapabilities } from './viewEditor';

describe('mysqlViewEditorCapabilities.buildPreviewSql', () => {
  it('keeps ALGORITHM, DEFINER, SQL SECURITY and CHECK OPTION', () => {
    const sql = mysqlViewEditorCapabilities.buildPreviewSql!({
      viewName: 'v_tricky',
      body: 'SELECT id FROM t',
      database: 'shop',
      mode: 'edit',
      algorithm: 'MERGE',
      securityType: 'INVOKER',
      checkOption: 'LOCAL',
      definer: 'alice@%'
    });
    expect(sql).toBe(
      'CREATE OR REPLACE ALGORITHM = MERGE DEFINER = `alice`@`%` SQL SECURITY INVOKER VIEW `shop`.`v_tricky` AS\nSELECT id FROM t WITH LOCAL CHECK OPTION;'
    );
  });

  it('omits DEFINER when absent, and replaces nothing with a new view', () => {
    const sql = mysqlViewEditorCapabilities.buildPreviewSql!({
      viewName: 'v_plain',
      body: 'SELECT 1',
      database: 'shop',
      mode: 'create',
      algorithm: 'UNDEFINED',
      securityType: 'DEFINER',
      checkOption: 'NONE'
    });
    expect(sql).toBe('CREATE SQL SECURITY DEFINER VIEW `shop`.`v_plain` AS\nSELECT 1;');
  });
});
