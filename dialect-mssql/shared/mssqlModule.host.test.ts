import { describe, expect, it } from 'vitest';
import { readModule } from './mssqlModule';

describe('readModule', () => {
  it('reads what a view has around its SELECT', () => {
    const raw =
      "/* made for the CREATE VIEW report */\nCREATE VIEW dbo.canvas_as ([a b], c) WITH SCHEMABINDING, VIEW_METADATA AS SELECT 1 AS x, 'AS' AS y";
    expect(readModule(raw, 'view')).toEqual({
      before: '/* made for the CREATE VIEW report */\n',
      columns: '([a b], c)',
      options: ['SCHEMABINDING', 'VIEW_METADATA'],
      isNotForReplication: false,
      body: "SELECT 1 AS x, 'AS' AS y"
    });
  });

  it('reads a view that begins with a CTE', () => {
    const { options, columns, body } = readModule(
      'create or alter view v as with c (n) as (select 1) select * from c',
      'view'
    );
    expect({ options, columns, body }).toEqual({
      options: [],
      columns: undefined,
      body: 'with c (n) as (select 1) select * from c'
    });
  });

  it('leaves the comments between the options out', () => {
    const { options } = readModule(
      'CREATE VIEW v WITH VIEW_METADATA -- keep\n, /* needed */ SCHEMABINDING\nAS SELECT 1 AS a',
      'view'
    );
    expect(options).toEqual(['VIEW_METADATA', 'SCHEMABINDING']);
  });

  it('reads the options of a trigger, whose EXECUTE AS is not the end of its header', () => {
    const raw =
      "CREATE TRIGGER dbo.trg_has ON dbo.t WITH EXECUTE AS 'someone', RECOMPILE AFTER INSERT NOT FOR REPLICATION AS BEGIN SET NOCOUNT ON END";
    expect(readModule(raw, 'trigger')).toEqual({
      before: '',
      columns: undefined,
      options: ["EXECUTE AS 'someone'", 'RECOMPILE'],
      isNotForReplication: true,
      body: 'BEGIN SET NOCOUNT ON END'
    });
  });

  it('keeps what is said in the rest of the header, above it', () => {
    const { before, body } = readModule(
      'CREATE TRIGGER t ON dbo.a -- audit\nAFTER INSERT AS SELECT 1 -- end',
      'trigger'
    );
    expect(before).toBe('-- audit\n');
    expect(body).toBe('SELECT 1 -- end');
  });

  it('keeps the comments between CREATE and the kind', () => {
    const raw = '-- first\nCREATE /* one */ OR ALTER -- two\n VIEW v AS SELECT 1 AS a';
    expect(readModule(raw, 'view').before).toBe('-- first\n/* one */\n-- two\n');
  });

  it('takes other text whole', () => {
    expect(readModule('SELECT 1', 'view').body).toBe('SELECT 1');
  });
});
