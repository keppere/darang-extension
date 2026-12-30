import { describe, expect, it } from 'vitest';
import type { FinalizeContext } from '@host/main/backup';
import { finalizeMysql } from './mysqlFinalize';

const TRIGGERS = ['a', 'b'];

/** A server whose two triggers fire in this order, with this comment on the database (undefined: it has no such column). */
const server = (order: string[], comment?: string) => (sql: string) => {
  if (/ACTION_ORDER/.test(sql)) {
    return order.map(name => ({ name, tbl: 't', timing: 'BEFORE', event: 'INSERT' }));
  }
  if (/information_schema\.SCHEMATA/.test(sql)) {
    return [comment === undefined ? {} : { SCHEMA_COMMENT: comment }];
  }
  if (/SHOW CREATE TRIGGER/.test(sql)) {
    return [
      {
        'SQL Original Statement':
          'CREATE DEFINER=`u`@`%` TRIGGER `a` BEFORE INSERT ON `t` FOR EACH ROW SET NEW.id = 1',
        sql_mode: ''
      }
    ];
  }
  if (/SHOW GRANTS/.test(sql)) return [{ g: 'GRANT ALL PRIVILEGES ON *.* TO `u`@`%`' }];
  return [];
};

type Answer = ReturnType<typeof server>;

function context(source: Answer, target: Answer, refusal?: Error) {
  const warnings: string[] = [];
  const ctx = {
    database: 'shop',
    q: (n: string) => `\`${n}\``,
    sourceRefs: [],
    source: async (sql: string) => ({ rows: source(sql) }),
    target: async (sql: string) => {
      if (refusal && /^\s*(DROP|CREATE|ALTER)/.test(sql)) throw refusal;
      return { rows: target(sql) };
    },
    warn: (w: string) => warnings.push(w)
  } as unknown as FinalizeContext;
  return { ctx, warnings };
}

describe('finalizeMysql', () => {
  const readOnly = Object.assign(new Error('Schema is in read only mode'), {
    code: 'ER_SCHEMA_READ_ONLY'
  });
  const gone = Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });

  it('ends when the destination takes no writes or is gone, while it orders triggers', async () => {
    for (const err of [readOnly, gone]) {
      const { ctx } = context(server(TRIGGERS), server([...TRIGGERS].reverse()), err);
      await expect(finalizeMysql(ctx)).rejects.toBe(err);
    }
  });

  it('ends when the destination takes no writes or is gone, at the comment of the database', async () => {
    for (const err of [readOnly, gone]) {
      const { ctx } = context(server([], 'the shop'), server([], ''), err);
      await expect(finalizeMysql(ctx)).rejects.toBe(err);
    }
  });

  it('only warns about a statement that was refused for itself', async () => {
    const { ctx, warnings } = context(
      server([], 'the shop'),
      server([], ''),
      new Error('access denied')
    );
    await finalizeMysql(ctx);
    expect(warnings).toEqual([expect.stringMatching(/comment of the database could not be/)]);
  });

  it('says that a comment has no place on a release that keeps none', async () => {
    const lost = context(server([], 'the shop'), server([]));
    await finalizeMysql(lost.ctx);
    expect(lost.warnings).toEqual([expect.stringMatching(/comment of the database/)]);
    const none = context(server([], ''), server([]));
    await finalizeMysql(none.ctx);
    expect(none.warnings).toEqual([]);
  });
});
