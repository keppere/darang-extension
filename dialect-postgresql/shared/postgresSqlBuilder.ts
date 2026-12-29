import type { TableDefinition, RlsPolicyInfo } from '@shared/types/query.types';
import { quoteIdent as q } from './postgresColumnDdl';
import { createTableStatements, editTableStatements } from './postgresTableDdl';

/** `ALTER TABLE … ENABLE ROW LEVEL SECURITY` + one `CREATE POLICY` per policy, for the SQL Code
 *  reference preview (P7). RLS is edited live in the RLS tab — this is display only. */
function buildRlsStatements(
  schemaAndTable: string,
  rls: { enabled: boolean; forced: boolean; policies: RlsPolicyInfo[] }
): string {
  const lines: string[] = [];
  if (rls.enabled) lines.push(`ALTER TABLE ${schemaAndTable} ENABLE ROW LEVEL SECURITY;`);
  if (rls.forced) lines.push(`ALTER TABLE ${schemaAndTable} FORCE ROW LEVEL SECURITY;`);
  for (const p of rls.policies) {
    let s = `CREATE POLICY ${q(p.name)} ON ${schemaAndTable}`;
    s += `\n  AS ${p.permissive ? 'PERMISSIVE' : 'RESTRICTIVE'}`;
    s += `\n  FOR ${p.command}`;
    if (p.roles.length)
      s += `\n  TO ${p.roles.map(r => (r === 'public' ? 'PUBLIC' : q(r))).join(', ')}`;
    if (p.using) s += `\n  USING (${p.using})`;
    if (p.withCheck) s += `\n  WITH CHECK (${p.withCheck})`;
    lines.push(s + ';');
  }
  return lines.join('\n');
}

/** One statement per line, with an empty line after each that spans several. */
const asScript = (statements: string[]) =>
  statements
    .map(sql => (sql.includes('\n') ? `${sql};\n` : `${sql};`))
    .join('\n')
    .trim();

/** The SQL Code tab: the statements a save runs (`postgresTableDdl.ts`), and row-level security for reference. */
export function buildPostgresPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  schema: string = def.schema || 'public'
): string {
  if (mode === 'create') {
    const script = asScript(createTableStatements(def, schema));
    const hasRls = def.rls && (def.rls.enabled || def.rls.policies.length > 0);
    return hasRls && def.rls
      ? `${script}\n\n${buildRlsStatements(`${q(schema)}.${q(def.name)}`, def.rls)}`
      : script;
  }
  if (!initialDefinition) return `-- No initial table structure loaded to compute SQL diff.`;

  const changes =
    asScript(editTableStatements(def, initialDefinition, { schema })) ||
    `-- No changes detected. Table is up to date.`;

  // Row-level security is edited live in the RLS tab, not by a save: its current state completes the picture.
  const { rls } = initialDefinition;
  if (!rls || !(rls.enabled || rls.policies.length > 0)) return changes;
  const policies = buildRlsStatements(`${q(schema)}.${q(initialDefinition.name)}`, rls);
  return `${changes}\n\n-- Row-Level Security (current state — managed in the RLS tab)\n${policies}`;
}
