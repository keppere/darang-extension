import type { TableDefinition } from '@shared/types/query.types';
import { quoteIdent as q } from './mysqlColumnDdl';
import { createTableStatement, editTableStatements } from './mysqlTableDdl';
import { parseMySQLVersion } from './versionGates';

/** The partitions of an existing table, for reference: the Partitions tab edits them. */
function partitionSql(def: TableDefinition): string {
  const partitionInfo = def.partitionInfo?.isPartitioned ? def.partitionInfo : undefined;
  if (!partitionInfo?.strategyDef) return '';
  const strategy = partitionInfo.strategyDef
    .trim()
    .replace(/^PARTITION\s+BY\s+/i, '')
    .trim();
  const by = /^(?:LINEAR\s+)?KEY$/i.test(strategy) ? `${strategy}()` : strategy;
  const partitions = partitionInfo.partitions ?? [];

  let list = '';
  if (partitions.length > 0) {
    const lines = partitions.map(p => {
      const bound = p.bound?.trim() ?? '';
      return `  PARTITION ${q(p.name)}${/^VALUES\b/i.test(bound) ? ` ${bound}` : ''}`;
    });
    list = /^(?:LINEAR\s+)?(?:HASH|KEY)\b/i.test(strategy)
      ? ` PARTITIONS ${partitions.length}`
      : ` (\n${lines.join(',\n')}\n)`;
  }
  return `\nPARTITION BY ${by}${list}`;
}

export function buildMySQLPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  serverVersion?: string
): string {
  const options = { isMariaDB: parseMySQLVersion(serverVersion).isMariaDB };
  if (mode === 'create') {
    const partitions = partitionSql(def);
    const note = partitions && '\n-- Subpartitions and per-partition options are not shown.';
    return `${createTableStatement(def, options)}${partitions};${note}`;
  }
  if (!initialDefinition) return `-- No initial table structure loaded to compute SQL diff.`;
  const statements = editTableStatements(def, initialDefinition, options);
  return statements.length > 0
    ? `${statements.join(';\n\n')};`
    : `-- No changes detected. Table is up to date.`;
}
