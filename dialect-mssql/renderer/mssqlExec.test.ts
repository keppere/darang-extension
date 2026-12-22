import { describe, it, expect } from 'vitest';
import { buildMssqlExec } from './mssqlExec';

describe('buildMssqlExec', () => {
  it('declares OUTPUT parameters, names every parameter and selects the outputs', () => {
    expect(buildMssqlExec('[dbo].[sp_calc]', '@in_val int, @out_double float OUTPUT')).toBe(
      'DECLARE @out_double float;\n' +
        'EXEC [dbo].[sp_calc] @in_val = NULL, @out_double = @out_double OUTPUT;\n' +
        'SELECT @out_double AS [out_double];'
    );
  });

  it('gives string and decimal outputs room, since a bare varchar variable holds one character', () => {
    const sql = buildMssqlExec('[dbo].[p]', '@msg nvarchar OUTPUT, @amt decimal OUTPUT');
    expect(sql).toContain('DECLARE @msg nvarchar(max);');
    expect(sql).toContain('DECLARE @amt decimal(38, 10);');
  });

  it('brackets the alias, so an output named like a keyword still runs', () => {
    expect(buildMssqlExec('[dbo].[p]', '@order int OUTPUT')).toContain('SELECT @order AS [order];');
  });

  it('is a plain EXEC when the procedure takes nothing, or the signature is unknown', () => {
    expect(buildMssqlExec('[dbo].[p]', '')).toBe('EXEC [dbo].[p];');
    expect(buildMssqlExec('[dbo].[p]', undefined)).toBe('EXEC [dbo].[p];');
  });

  it('has no SELECT or DECLARE when there are only input parameters', () => {
    expect(buildMssqlExec('[dbo].[p]', '@a int, @b date')).toBe(
      'EXEC [dbo].[p] @a = NULL, @b = NULL;'
    );
  });
});
