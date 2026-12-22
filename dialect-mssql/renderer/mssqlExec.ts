/**
 * The script the "Call…" action opens for a SQL Server procedure: a declared variable for every OUTPUT
 * parameter, an `EXEC` that names every parameter (`@in = NULL` for the ones to fill in), and a SELECT of
 * the outputs. `argTypes` is the signature the catalog gives, e.g. `@in_val int, @out_double float OUTPUT`.
 */

// The catalog gives the type name without a length, and a bare `varchar` variable is varchar(1): give the
// declarations room instead, since they only receive values.
const DECLARE_TYPE: Record<string, string> = {
  char: 'varchar(max)',
  varchar: 'varchar(max)',
  nchar: 'nvarchar(max)',
  nvarchar: 'nvarchar(max)',
  binary: 'varbinary(max)',
  varbinary: 'varbinary(max)',
  decimal: 'decimal(38, 10)',
  numeric: 'numeric(38, 10)'
};

export function buildMssqlExec(qualifiedName: string, argTypes: string | undefined): string {
  const params = (argTypes ?? '')
    .split(',')
    .map(a => a.trim())
    .filter(Boolean)
    .map(a => {
      const m = /^(@\S+)\s+(\S+)(?:\s+(OUTPUT|OUT))?$/i.exec(a);
      return m ? { name: m[1], type: m[2], out: !!m[3] } : null;
    })
    .filter((p): p is { name: string; type: string; out: boolean } => p !== null);

  if (params.length === 0) return `EXEC ${qualifiedName};`;

  const outs = params.filter(p => p.out);
  const declares = outs.map(
    p => `DECLARE ${p.name} ${DECLARE_TYPE[p.type.toLowerCase()] ?? p.type};`
  );
  const args = params.map(p => (p.out ? `${p.name} = ${p.name} OUTPUT` : `${p.name} = NULL`));
  const lines = [...declares, `EXEC ${qualifiedName} ${args.join(', ')};`];
  if (outs.length > 0) {
    lines.push(
      `SELECT ${outs.map(p => `${p.name} AS [${p.name.slice(1).replace(/]/g, ']]')}]`).join(', ')};`
    );
  }
  return lines.join('\n');
}
