import { defineMainExtension } from '@host/main/define';
import { postgresqlCore } from '@ext/dialect-postgresql/shared';
import type { DialectMain, ExportSelectStrategy } from '@host/main/dialects';
import { postgresqlStrategy } from './export/postgresql';
import { postgresDialect } from './backup/pgDialect';

/** PostgreSQL date/time columns: how to read each as text. Key columns keep their raw value for paging. */
function pgTemporalTextExpression(type: string, quotedColumn: string): string | null {
  const t = type.trim().toLowerCase();
  if (/^timestamp(\(\d+\))?\s+with time zone$|^timestamptz$/.test(t)) {
    return `CASE WHEN isfinite(${quotedColumn}) THEN to_char(${quotedColumn} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') ELSE ${quotedColumn}::text END`;
  }
  if (
    /^date$/.test(t) ||
    /^timestamp(\(\d+\))?(\s+without time zone)?$/.test(t) ||
    /^timetz$|^time(\(\d+\))?\s+(with|without) time zone$|^time(\(\d+\))?$/.test(t)
  ) {
    return `${quotedColumn}::text`;
  }
  return null;
}

const postgresExportSelect: ExportSelectStrategy = async ({
  adapter,
  database,
  schema,
  tableName,
  quote,
  temporalAsText
}) => {
  if (!temporalAsText) return { select: '*', formatRows: rows => rows };
  const aliases = new Map<string, string>();
  let select = '*';
  try {
    const cols = await adapter.getColumns(database, tableName, schema || undefined);
    const extra: string[] = [];
    for (const c of cols) {
      const expression = pgTemporalTextExpression(c.type, quote(c.name));
      if (!expression) continue;
      const alias = `__darang_txt_${aliases.size}`;
      aliases.set(c.name, alias);
      extra.push(`${expression} AS ${quote(alias)}`);
    }
    if (extra.length > 0) select = `*, ${extra.join(', ')}`;
  } catch {
    aliases.clear();
  }
  const formatRows = (rows: Record<string, unknown>[]) => {
    if (aliases.size === 0) return rows;
    for (const row of rows) {
      for (const [column, alias] of aliases) {
        row[column] = row[alias];
        delete row[alias];
      }
    }
    return rows;
  };
  return { select, formatRows };
};

export const postgresqlMain: DialectMain = {
  exportDialect: postgresqlStrategy,
  exportSelect: postgresExportSelect,
  backup: postgresDialect,
  runFileDbOps: {
    adminDatabase: 'postgres',
    // The adapter closes its own pools to the database first; a raw DROP fails while one is open.
    dropDatabase: async (adapter, _stmt, name) => {
      await adapter.dropDatabase(name);
    },
    // PostgreSQL's pool router only targets databases it already knows: the dump's following `\c` / statements
    // must land in the new one.
    afterCreateDatabase: async (adapter, name) => {
      await adapter.registerDatabase?.(name);
    },
    sendsUse: true
  },
  aiProfile: {
    label: 'PostgreSQL',
    rules: [
      'Quote identifiers with double quotes only when needed (mixed case, reserved words, spaces); never use backticks or square brackets.',
      'Qualify tables as schema.table exactly as the catalog lists them.',
      'Limit rows with LIMIT n [OFFSET m]. Case-insensitive match: ILIKE.',
      "Dates: now(), current_date, now() - interval '7 days', date_trunc('month', ts), to_char(ts, 'YYYY-MM').",
      "Casts: expr::type or CAST(expr AS type). JSON: col->'k' (json), col->>'k' (text), jsonb operators @>, ?.",
      "Aggregates: string_agg(x, ','), COUNT(*) FILTER (WHERE cond), array_agg(x). Use DISTINCT ON (col) for first-per-group.",
      'Every selected column must be grouped or aggregated. Booleans are true/false.'
    ]
  }
};

/** The dialect's main entry: the host registers its core and this main half. */
export const postgresqlMainExtension = defineMainExtension({
  kind: 'dialect',
  core: postgresqlCore,
  main: postgresqlMain
});

export const postgresqlMainPack = postgresqlMainExtension.pack;
