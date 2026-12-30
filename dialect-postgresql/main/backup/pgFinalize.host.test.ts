import { describe, expect, it } from 'vitest';
import type { FinalizeContext } from '@host/main/backup';
import { finalizePg } from './pgFinalize';

type Rows = Record<string, unknown>[];

const owner = (seq: string, tbl: string) => ({
  seq_schema: 'public',
  seq,
  t_schema: 'public',
  tbl,
  col: 'id',
  identity: true
});

/** A server with these sequences (name → last value), the columns they belong to, and these comments. */
const server =
  (sequences: Record<string, string>, owners: Rows, comments: Rows) =>
  (sql: string): Rows => {
    if (/AS seq_schema/.test(sql)) return owners;
    if (/FROM pg_sequences/.test(sql)) {
      return Object.keys(sequences).map(name => ({ schema: 'public', name }));
    }
    if (/is_called AS called/.test(sql)) {
      return Object.values(sequences).map((last, i) => ({ n: String(i), last, called: true }));
    }
    if (/shobj_description/.test(sql)) return comments;
    return [];
  };

function context(source: (sql: string) => Rows, target: (sql: string) => Rows) {
  const written: string[] = [];
  const warnings: string[] = [];
  let refusal: Error | undefined;
  const ctx = {
    database: 'shop',
    q: (n: string) => `"${n}"`,
    sourceRefs: [{ kind: 'matview', schema: 'public', name: 'mv' }],
    source: async (sql: string) => ({ rows: source(sql) }),
    target: async (sql: string) => {
      if (/^\s*(COMMENT|ALTER|SELECT setval)/.test(sql)) {
        written.push(sql);
        if (refusal) throw refusal;
      }
      return { rows: target(sql) };
    },
    warn: (w: string) => warnings.push(w)
  } as unknown as FinalizeContext;
  return { ctx, written, warnings, refuse: (err: Error) => (refusal = err) };
}

describe('finalizePg', () => {
  it('leaves a sequence alone that only has the name of an identity column whose table is missing', async () => {
    const { ctx, written } = context(
      server({ counted_id_seq: '500' }, [owner('counted_id_seq', 'tallied')], []),
      server({ counted_id_seq: '3' }, [], [])
    );
    await finalizePg(ctx);
    expect(written).toEqual([]);
  });

  const refusals = {
    'takes no writes': Object.assign(new Error('cannot execute in a read-only transaction'), {
      code: '25006'
    }),
    'has no room': Object.assign(new Error('could not extend file'), { code: '53100' }),
    'is gone': new Error('Connection terminated unexpectedly')
  };
  for (const [what, err] of Object.entries(refusals)) {
    it(`ends at the first write of a destination that ${what}, for counters and for comments`, async () => {
      const counters = context(
        server({ a: '5', b: '6' }, [], []),
        server({ a: '1', b: '1' }, [], [])
      );
      counters.refuse(err);
      await expect(finalizePg(counters.ctx)).rejects.toBe(err);
      expect(counters.written).toHaveLength(1);

      const said = (comment: string) =>
        ['a', 'b'].map(name => ({
          what: `EXTENSION ${name}`,
          target: `EXTENSION ${name}`,
          comment
        }));
      const comments = context(server({}, [], said('new')), server({}, [], said('old')));
      comments.refuse(err);
      await expect(finalizePg(comments.ctx)).rejects.toBe(err);
      expect(comments.written).toHaveLength(1);
    });
  }

  it('ends when a server is lost while it only reads', async () => {
    const gone = new Error('Connection terminated unexpectedly');
    for (const read of [/count\(\*\)::text AS n/, /count\(\*\)::int AS n/]) {
      const { ctx } = context(
        sql => {
          if (read.test(sql)) throw gone;
          return [];
        },
        () => []
      );
      await expect(finalizePg(ctx)).rejects.toBe(gone);
    }
  });

  it('names a counter that could not be set, and goes on', async () => {
    const { ctx, written, warnings, refuse } = context(
      server({ a: '5', b: '6' }, [], []),
      server({ a: '1', b: '1' }, [], [])
    );
    refuse(new Error('permission denied'));
    await finalizePg(ctx);
    expect(written).toHaveLength(2);
    expect(warnings).toEqual([expect.stringMatching(/^2 sequences could not be set/)]);
  });
});
