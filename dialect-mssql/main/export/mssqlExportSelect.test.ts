import { describe, expect, it } from 'vitest';
import { buildMssqlExportSelectList } from './mssqlExportSelect';

describe('buildMssqlExportSelectList', () => {
  it('reads datetimeoffset with its own offset (style 121) and sql_variant as a typed literal', () => {
    const q = (n: string) => `[${n}]`;
    const sel = buildMssqlExportSelectList(
      [
        { name: 'o', type: 'datetimeoffset(7)' },
        { name: 'v', type: 'sql_variant' }
      ],
      [],
      q
    );
    expect(sel).toContain('CONVERT(VARCHAR(40), [o], 121) AS [o]');
    expect(sel).toContain("SQL_VARIANT_PROPERTY([v], 'BaseType')");
    expect(sel).toContain('AS [v]');
  });

  it('reads money and decimals wider than 15 digits as exact text', () => {
    const q = (n: string) => `[${n}]`;
    expect(
      buildMssqlExportSelectList(
        [
          { name: 'm', type: 'money' },
          { name: 'sm', type: 'smallmoney' },
          { name: 'd38', type: 'decimal(38,10)' },
          { name: 'n20', type: 'numeric(20, 2)' },
          { name: 'd10', type: 'decimal(10,2)' },
          { name: 'f', type: 'float' }
        ],
        [],
        q
      )
    ).toBe(
      'CONVERT(VARCHAR(40), [m], 2) AS [m], CONVERT(VARCHAR(40), [sm], 2) AS [sm], ' +
        'CONVERT(VARCHAR(60), [d38]) AS [d38], CONVERT(VARCHAR(60), [n20]) AS [n20], [d10], [f]'
    );
  });

  it('reads sub-millisecond temporal columns as ISO strings, but never key columns', () => {
    const q = (n: string) => `[${n}]`;
    expect(
      buildMssqlExportSelectList(
        [
          { name: 'id', type: 'datetime2(7)' },
          { name: 'a', type: 'datetime2(7)' },
          { name: 't', type: 'time(3)' },
          { name: 'o', type: 'datetimeoffset(3)' },
          { name: 'n', type: 'int' },
          { name: 'p', type: 'datetime2', isPeriodColumn: true }
        ],
        ['id'],
        q
      )
    ).toBe(
      '[id], CONVERT(VARCHAR(40), [a], 126) AS [a], CONVERT(VARCHAR(40), [t], 126) AS [t], ' +
        'CONVERT(VARCHAR(40), [o], 121) AS [o], [n]'
    );
  });
});
