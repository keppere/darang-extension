import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MySQLAdapter } from './MySQLAdapter';
import { parseRoutineName } from './MySQLAdapter.routine';

describe('parseRoutineName', () => {
  it('reads a bare backtick-quoted name', () => {
    expect(parseRoutineName('CREATE FUNCTION `add_one`(p INT) RETURNS INT RETURN p + 1')).toBe(
      'add_one'
    );
  });

  it('reads a db-qualified name', () => {
    expect(
      parseRoutineName('CREATE PROCEDURE `shop`.`sync_orders`()\nBEGIN\n  SELECT 1;\nEND')
    ).toBe('sync_orders');
  });

  it('reads an unquoted name and skips a DEFINER clause', () => {
    expect(
      parseRoutineName(
        'CREATE DEFINER=`root`@`localhost` FUNCTION calc_total(x INT) RETURNS INT\nBEGIN\n RETURN x;\nEND'
      )
    ).toBe('calc_total');
  });

  it('skips a DEFINER clause whose account name contains spaces', () => {
    expect(
      parseRoutineName(
        'CREATE DEFINER=`app service`@`10.0.0.%` PROCEDURE `shop`.`reindex`()\nBEGIN\n  SELECT 1;\nEND'
      )
    ).toBe('reindex');
  });

  it('skips a single-quoted / spaced DEFINER clause', () => {
    expect(
      parseRoutineName(
        "CREATE DEFINER = 'app service'@'localhost' FUNCTION calc(x INT) RETURNS INT RETURN x"
      )
    ).toBe('calc');
  });

  it('is not fooled by a comment mentioning CREATE FUNCTION', () => {
    expect(
      parseRoutineName(
        '-- CREATE FUNCTION decoy()\nCREATE FUNCTION `real_fn`() RETURNS INT RETURN 1'
      )
    ).toBe('real_fn');
  });

  it('reads a CREATE OR REPLACE FUNCTION name', () => {
    expect(
      parseRoutineName('CREATE OR REPLACE FUNCTION `replace_fn`(p INT) RETURNS INT RETURN p * 2')
    ).toBe('replace_fn');
  });

  it('reads a CREATE OR REPLACE DEFINER PROCEDURE name', () => {
    expect(
      parseRoutineName(
        'CREATE OR REPLACE DEFINER=root@localhost PROCEDURE `shop`.`replace_proc`()\nBEGIN\n  SELECT 1;\nEND'
      )
    ).toBe('replace_proc');
  });

  it('reads a double-quoted name under ANSI_QUOTES (bare and db-qualified)', () => {
    expect(
      parseRoutineName(
        'CREATE DEFINER="root"@"localhost" FUNCTION "fn_tricky"("p" INT) RETURNS INT RETURN "p"'
      )
    ).toBe('fn_tricky');
    expect(
      parseRoutineName('CREATE PROCEDURE "my ""db"""."sp ""tricky"""() BEGIN SELECT 1; END')
    ).toBe('sp "tricky"');
  });

  it('returns empty string when no clause is present', () => {
    expect(parseRoutineName('SELECT 1')).toBe('');
  });
});

describe('MySQLAdapter routine mixin', () => {
  let adapter: MySQLAdapter;
  let querySpy: ReturnType<typeof vi.spyOn>;
  let runSpy: ReturnType<typeof vi.spyOn>;

  const fakeResult = (rows: Record<string, unknown>[]) => ({
    rows,
    fields: [],
    executionTimeMs: 0,
    sql: ''
  });

  beforeEach(() => {
    adapter = new MySQLAdapter();
    querySpy = vi.spyOn(adapter, 'query').mockResolvedValue(fakeResult([]));
    runSpy = vi.spyOn(adapter, 'runOnOwnConnection').mockResolvedValue([]);
  });

  it('getFunctions lists routines with signatures from information_schema', async () => {
    querySpy
      .mockResolvedValueOnce(fakeResult([{ name: 'add_tax', returnType: 'decimal(10,2)' }]))
      .mockResolvedValueOnce(
        fakeResult([
          { routine: 'add_tax', pos: 0, mode: null, pname: null, dtype: 'decimal(10,2)' },
          { routine: 'add_tax', pos: 1, mode: 'IN', pname: 'amount', dtype: 'decimal(10,2)' }
        ])
      );

    const fns = await adapter.getFunctions('shop');

    expect(fns).toEqual([
      {
        name: 'add_tax',
        language: 'sql',
        returnType: 'decimal(10,2)',
        argTypes: 'amount decimal(10,2)',
        definition: undefined
      }
    ]);
  });

  it('getProcedure returns the SHOW CREATE PROCEDURE body', async () => {
    querySpy
      .mockResolvedValueOnce(
        fakeResult([{ 'Create Procedure': 'CREATE PROCEDURE `p`()\nBEGIN\n SELECT 1;\nEND' }])
      )
      .mockResolvedValueOnce(fakeResult([{ name: 'p', returnType: null }]))
      .mockResolvedValueOnce(fakeResult([]));

    const def = await adapter.getProcedure('shop', 'p');

    expect(querySpy).toHaveBeenCalledWith('SHOW CREATE PROCEDURE `shop`.`p`');
    expect(def.definition).toContain('CREATE PROCEDURE `p`()');
    expect(def.returnType).toBe('void');

    // Loading one routine restricts the information_schema lookups to that routine rather
    // than scanning the whole schema.
    const calls = querySpy.mock.calls as unknown as [string, unknown[]?][];
    const routinesCall = calls.find(c => /FROM information_schema\.ROUTINES/.test(c[0]));
    const paramsCall = calls.find(c => /FROM information_schema\.PARAMETERS/.test(c[0]));
    expect(routinesCall?.[0]).toMatch(/ROUTINE_NAME = \?/);
    expect(routinesCall?.[1]).toEqual(['shop', 'PROCEDURE', 'p']);
    expect(paramsCall?.[0]).toMatch(/SPECIFIC_NAME = \?/);
    expect(paramsCall?.[1]).toEqual(['shop', 'PROCEDURE', 'p']);
  });

  it('createOrReplaceFunction makes a new function with one statement', async () => {
    querySpy.mockResolvedValueOnce(fakeResult([])); // no function of that name

    const ddl = 'CREATE FUNCTION `f`() RETURNS INT DETERMINISTIC\nBEGIN\n RETURN 1;\nEND';
    await adapter.createOrReplaceFunction('shop', ddl);

    expect(runSpy.mock.calls).toEqual([[[ddl], 'shop']]);
  });

  it('dropFunction / dropProcedure issue IF EXISTS drops', async () => {
    await adapter.dropFunction('shop', 'f');
    await adapter.dropProcedure('shop', 'p');
    expect(querySpy).toHaveBeenCalledWith('DROP FUNCTION IF EXISTS `shop`.`f`');
    expect(querySpy).toHaveBeenCalledWith('DROP PROCEDURE IF EXISTS `shop`.`p`');
  });
});
