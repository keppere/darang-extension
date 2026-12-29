import type {
  TableDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition
} from '@shared/types/query.types';
import { parseColumnType } from '@host/shared/columnType';
import { isMySQLFeatureSupported } from './versionGates';

/** The `CREATE TABLE` / `ADD` clause keyword for a secondary index. FULLTEXT and
 *  SPATIAL are their own prefixes in MySQL — not a `USING` algorithm. */
export function mysqlIndexKeyword(
  idx: Pick<IndexDefinition, 'unique' | 'indexType'>,
  form: 'KEY' | 'INDEX'
) {
  if (idx.indexType === 'FULLTEXT') return `FULLTEXT ${form}`;
  if (idx.indexType === 'SPATIAL') return `SPATIAL ${form}`;
  return idx.unique ? `UNIQUE ${form}` : form;
}

/** `` `display_name`(16), `email` `` — per-column prefix length, aligned with `columns`. */
export function mysqlIndexCols(
  idx: Pick<IndexDefinition, 'columns' | 'prefixLengths'>,
  q: (n: string) => string
) {
  return idx.columns
    .map((c, i) => {
      const len = idx.prefixLengths?.[i];
      return len != null && Number.isFinite(len) ? `${q(c)}(${len})` : q(c);
    })
    .join(', ');
}

/** `UNIQUE`-flagged columns that need a key of their own: no index of the definition covers them yet. */
export function columnsNeedingUniqueKey(def: TableDefinition): ColumnDefinition[] {
  const covered = new Set(
    def.indexes
      .filter(i => !i.isPrimary && i.unique && i.name.trim() && i.columns.length === 1)
      .map(i => i.columns[0])
  );
  return def.columns.filter(c => c.isUnique && !c.isPrimaryKey && !covered.has(c.name));
}

/** A default as SQL: an expression stays as typed, anything else is a value and is quoted. */
export function mysqlDefaultSql(value: string): string {
  // MySQL takes these two only as an expression.
  if (/^CURRENT_(?:DATE|TIME)(?:\(\d*\))?$/i.test(value)) return `(${value})`;
  const isExpression =
    /^(?:NULL|TRUE|FALSE|(?:CURRENT_TIMESTAMP(?:\(\d*\))?|NOW\(\d*\))(?:\s+ON\s+UPDATE\s.+)?)$/i.test(
      value
    ) ||
    value === "''" ||
    /^-?\d+(\.\d+)?$/.test(value) ||
    (value.startsWith('(') && value.endsWith(')'));
  return isExpression ? value : `'${value.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
}

const normPrefix = (idx: Pick<IndexDefinition, 'columns' | 'prefixLengths'>) =>
  idx.columns.map((_, i) => idx.prefixLengths?.[i] ?? null);

const SPATIAL_TYPES = new Set([
  'GEOMETRY',
  'POINT',
  'LINESTRING',
  'POLYGON',
  'MULTIPOINT',
  'MULTILINESTRING',
  'MULTIPOLYGON',
  'GEOMETRYCOLLECTION'
]);
const isSpatialType = (type: string) => SPATIAL_TYPES.has(type.toUpperCase());

export function buildMySQLPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition,
  serverVersion?: string
): string {
  const q = (n: string) => `\`${n.replace(/`/g, '``')}\``;
  const supportsSrid = isMySQLFeatureSupported('spatialSridSupported', serverVersion);
  const supportsEnforcement = isMySQLFeatureSupported('checkConstraintsEnforcement', serverVersion);

  const buildColSQL = (col: ColumnDefinition) => {
    let colType = col.type.toUpperCase();
    if (col.length) colType += `(${col.length})`;
    if (col.unsigned) colType += ' UNSIGNED';
    let line = `${q(col.name)} ${colType}`;

    if (supportsSrid && isSpatialType(col.type) && col.srid != null && Number.isFinite(col.srid)) {
      line += ` SRID ${col.srid}`;
    }

    if (col.collation) {
      line += ` COLLATE ${col.collation}`;
    }

    if (col.isGenerated && col.generationExpression) {
      line += ` GENERATED ALWAYS AS (${col.generationExpression}) ${col.generationType || 'VIRTUAL'}`;
    } else {
      line += col.nullable ? ' NULL' : ' NOT NULL';
      if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
        line += ` DEFAULT ${mysqlDefaultSql(col.defaultValue)}`;
      }
      if (col.isAutoIncrement) line += ' AUTO_INCREMENT';
      if (col.onUpdate) line += ` ON UPDATE ${col.onUpdate}`;
    }

    if (col.comment) {
      line += ` COMMENT '${col.comment.replace(/'/g, "''")}'`;
    }
    return line;
  };

  if (mode === 'create') {
    const lines: string[] = [];
    for (const col of def.columns) {
      lines.push('  ' + buildColSQL(col));
    }
    const pkCols = def.columns.filter(c => c.isPrimaryKey);
    if (pkCols.length > 0) lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
    for (const col of columnsNeedingUniqueKey(def)) {
      lines.push(`  UNIQUE KEY ${q('uq_' + col.name)} (${q(col.name)})`);
    }
    for (const idx of def.indexes.filter(i => !i.isPrimary)) {
      const kw = mysqlIndexKeyword(idx, 'KEY');
      const using = idx.indexType === 'HASH' ? ' USING HASH' : '';
      lines.push(`  ${kw} ${q(idx.name)} (${mysqlIndexCols(idx, q)})${using}`);
    }
    if (def.foreignKeys && def.foreignKeys.length > 0) {
      for (const fk of def.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => q(c)).join(', ');
          const refCols = fk.referencedColumns.map(c => q(c)).join(', ');
          let fkLine = `  CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(fk.referencedTable)} (${refCols})`;
          if (fk.onUpdate) fkLine += ` ON UPDATE ${fk.onUpdate}`;
          if (fk.onDelete) fkLine += ` ON DELETE ${fk.onDelete}`;
          lines.push(fkLine);
        }
      }
    }
    if (def.checks && def.checks.length > 0) {
      for (const chk of def.checks) {
        if (chk.expression.trim()) {
          const enforced = supportsEnforcement && chk.enforced === false ? ' NOT ENFORCED' : '';
          lines.push(`  CONSTRAINT ${q(chk.name)} CHECK (${chk.expression})${enforced}`);
        }
      }
    }
    let sql = `CREATE TABLE ${q(def.name)} (\n${lines.join(',\n')}\n)`;
    const opts: string[] = [];
    if (def.engine) opts.push(`ENGINE=${def.engine}`);
    if (def.charset) opts.push(`DEFAULT CHARSET=${def.charset}`);
    if (def.collation) opts.push(`COLLATE=${def.collation}`);
    if (def.comment) opts.push(`COMMENT='${def.comment}'`);
    if (def.autoIncrementStart) opts.push(`AUTO_INCREMENT=${def.autoIncrementStart}`);
    if (def.rowFormat) opts.push(`ROW_FORMAT=${def.rowFormat}`);
    if (opts.length) sql += '\n' + opts.join(' ');

    const partInfo = def.partitionInfo?.isPartitioned ? def.partitionInfo : undefined;
    if (partInfo?.strategyDef) {
      const rawStrategy = partInfo.strategyDef.trim();
      const strategyDef = rawStrategy.replace(/^PARTITION\s+BY\s+/i, '').trim();
      let formattedStrategy = strategyDef;
      if (/^(?:LINEAR\s+)?KEY$/i.test(strategyDef)) {
        formattedStrategy = `${strategyDef}()`;
      }
      const isHashOrKey = /^(?:LINEAR\s+)?(HASH|KEY)\b/i.test(strategyDef);
      const partitions = partInfo.partitions ?? [];

      if (isHashOrKey) {
        const countClause = partitions.length > 0 ? ` PARTITIONS ${partitions.length}` : '';
        sql += `\nPARTITION BY ${formattedStrategy}${countClause};`;
      } else if (partitions.length > 0) {
        const partLines = partitions.map(p => {
          const boundStr = p.bound?.trim() ?? '';
          if (/^VALUES\b/i.test(boundStr)) {
            return `  PARTITION ${q(p.name)} ${boundStr}`;
          }
          return `  PARTITION ${q(p.name)}`;
        });
        sql += `\nPARTITION BY ${formattedStrategy} (\n${partLines.join(',\n')}\n);`;
      } else {
        sql += `\nPARTITION BY ${formattedStrategy};`;
      }
      sql += '\n-- Subpartitions and per-partition options are not shown.';
      return sql;
    }

    return sql + ';';
  } else {
    const oldDef = initialDefinition;
    if (!oldDef) {
      return `-- No initial table structure loaded to compute SQL diff.`;
    }

    const clauses: string[] = [];
    const oldColMap = new Map(oldDef.columns.map(c => [c.name, c]));
    const newColByOriginal = new Map(def.columns.map(c => [c.originalName ?? c.name, c]));
    const oldColNames = oldDef.columns.map(c => c.name);

    // 1. DROP columns
    for (const old of oldDef.columns) {
      if (!newColByOriginal.has(old.name)) {
        clauses.push(`DROP COLUMN ${q(old.name)}`);
      }
    }

    // 2. ADD or CHANGE/MODIFY columns
    for (let colIdx = 0; colIdx < def.columns.length; colIdx++) {
      const col = def.columns[colIdx];
      const origName = col.originalName ?? col.name;
      const existingOld = oldColMap.get(origName);

      // Compute position clause
      const origIndex = oldColNames.indexOf(origName);
      const expectedPrevOrigName =
        colIdx > 0 ? (def.columns[colIdx - 1].originalName ?? def.columns[colIdx - 1].name) : null;
      const actualPrevOrigName = origIndex > 0 ? oldColNames[origIndex - 1] : null;

      let positionClause = '';
      if (expectedPrevOrigName !== actualPrevOrigName) {
        positionClause = colIdx === 0 ? ' FIRST' : ` AFTER ${q(def.columns[colIdx - 1].name)}`;
      }

      if (!existingOld) {
        clauses.push(`ADD COLUMN ${buildColSQL(col)}${positionClause}`);
      } else if (origName !== col.name) {
        clauses.push(`CHANGE COLUMN ${q(origName)} ${buildColSQL(col)}${positionClause}`);
      } else {
        const parsedOld = parseColumnType(existingOld.type);
        const hasDiff =
          existingOld.name !== col.name ||
          parsedOld.type !== col.type.toUpperCase() ||
          (existingOld.length ?? parsedOld.length) !== col.length ||
          existingOld.nullable !== col.nullable ||
          existingOld.defaultValue !== col.defaultValue ||
          existingOld.isPrimaryKey !== col.isPrimaryKey ||
          existingOld.isAutoIncrement !== col.isAutoIncrement ||
          (existingOld.unsigned ?? parsedOld.unsigned) !== col.unsigned ||
          existingOld.comment !== col.comment ||
          existingOld.isGenerated !== col.isGenerated ||
          existingOld.generationExpression !== col.generationExpression ||
          existingOld.generationType !== col.generationType ||
          existingOld.collation !== col.collation ||
          (existingOld.srid ?? null) !== (col.srid ?? null);

        if (hasDiff || positionClause) {
          clauses.push(`MODIFY COLUMN ${buildColSQL(col)}${positionClause}`);
        }
      }
    }

    // 3. PRIMARY KEY changes
    const oldPKs = oldDef.columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const newPKs = def.columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const pkChanged = JSON.stringify(oldPKs.sort()) !== JSON.stringify(newPKs.sort());
    if (pkChanged) {
      if (oldPKs.length > 0) clauses.push('DROP PRIMARY KEY');
      if (newPKs.length > 0) clauses.push(`ADD PRIMARY KEY (${newPKs.map(n => q(n)).join(', ')})`);
    }

    // 4. Index changes
    const oldIdxMap = new Map(
      (oldDef.indexes ?? []).filter(i => !i.isPrimary).map(i => [i.name, i])
    );
    const newIdxMap = new Map((def.indexes ?? []).filter(i => !i.isPrimary).map(i => [i.name, i]));

    for (const [name] of oldIdxMap) {
      if (!newIdxMap.has(name)) clauses.push(`DROP INDEX ${q(name)}`);
    }
    for (const [name, idx] of newIdxMap) {
      const oldIdx = oldIdxMap.get(name);
      const hasIdxDiff =
        !oldIdx ||
        oldIdx.unique !== idx.unique ||
        oldIdx.indexType !== idx.indexType ||
        JSON.stringify(oldIdx.columns) !== JSON.stringify(idx.columns) ||
        JSON.stringify(normPrefix(oldIdx)) !== JSON.stringify(normPrefix(idx));

      if (hasIdxDiff) {
        if (oldIdx) clauses.push(`DROP INDEX ${q(name)}`);
        const keyword = mysqlIndexKeyword(idx, 'INDEX');
        const cols = mysqlIndexCols(idx, q);
        // USING is a BTREE/HASH algorithm hint — FULLTEXT/SPATIAL are the keyword itself.
        const using = idx.indexType === 'HASH' ? ' USING HASH' : '';
        clauses.push(`ADD ${keyword} ${q(name)} (${cols})${using}`);
      }
    }

    // 5. Foreign Key changes
    const oldFKMap = new Map<string, ForeignKeyDefinition>();
    for (const fk of oldDef.foreignKeys ?? []) {
      oldFKMap.set(fk.name, fk);
    }
    const newFKMap = new Map(
      (def.foreignKeys ?? [])
        .filter(
          fk => fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0
        )
        .map(fk => [fk.name, fk])
    );

    for (const [name, oldFk] of oldFKMap) {
      const newFk = newFKMap.get(name);
      const hasFkDiff =
        !newFk ||
        JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
        oldFk.referencedTable !== newFk.referencedTable ||
        JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
        oldFk.onUpdate !== newFk.onUpdate ||
        oldFk.onDelete !== newFk.onDelete;

      if (hasFkDiff) {
        clauses.push(`DROP FOREIGN KEY ${q(name)}`);
      }
    }
    for (const [name, newFk] of newFKMap) {
      const oldFk = oldFKMap.get(name);
      const hasFkDiff =
        !oldFk ||
        JSON.stringify(oldFk.columns) !== JSON.stringify(newFk.columns) ||
        oldFk.referencedTable !== newFk.referencedTable ||
        JSON.stringify(oldFk.referencedColumns) !== JSON.stringify(newFk.referencedColumns) ||
        oldFk.onUpdate !== newFk.onUpdate ||
        oldFk.onDelete !== newFk.onDelete;

      if (hasFkDiff) {
        const fkCols = newFk.columns.map(c => q(c)).join(', ');
        const refCols = newFk.referencedColumns.map(c => q(c)).join(', ');
        let fkClause = `ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES ${q(newFk.referencedTable)} (${refCols})`;
        if (newFk.onUpdate) fkClause += ` ON UPDATE ${newFk.onUpdate}`;
        if (newFk.onDelete) fkClause += ` ON DELETE ${newFk.onDelete}`;
        clauses.push(fkClause);
      }
    }

    // 6. Check Constraint changes
    const oldChkMap = new Map((oldDef.checks ?? []).map(c => [c.name, c]));
    const newChkMap = new Map(
      (def.checks ?? []).filter(c => c.expression.trim()).map(c => [c.name, c])
    );

    for (const [name, oldChk] of oldChkMap) {
      const newChk = newChkMap.get(name);
      const hasChkDiff =
        !newChk || oldChk.expression !== newChk.expression || oldChk.enforced !== newChk.enforced;

      if (hasChkDiff) {
        clauses.push(`DROP CONSTRAINT ${q(name)}`);
      }
    }
    for (const [name, newChk] of newChkMap) {
      const oldChk = oldChkMap.get(name);
      const hasChkDiff =
        !oldChk || oldChk.expression !== newChk.expression || oldChk.enforced !== newChk.enforced;

      if (hasChkDiff) {
        const enforced = supportsEnforcement && newChk.enforced === false ? ' NOT ENFORCED' : '';
        clauses.push(`ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression})${enforced}`);
      }
    }

    // 7. Table Options
    const opts: string[] = [];
    if (def.engine && def.engine !== oldDef.engine) opts.push(`ENGINE=${def.engine}`);
    if (def.charset && def.charset !== oldDef.charset) opts.push(`DEFAULT CHARSET=${def.charset}`);
    if (def.collation && def.collation !== oldDef.collation) opts.push(`COLLATE=${def.collation}`);
    if (def.comment !== undefined && def.comment !== oldDef.comment) {
      opts.push(`COMMENT='${def.comment.replace(/'/g, "''")}'`);
    }
    if (def.autoIncrementStart && def.autoIncrementStart !== oldDef.autoIncrementStart) {
      opts.push(`AUTO_INCREMENT=${def.autoIncrementStart}`);
    }
    if (def.rowFormat !== oldDef.rowFormat) {
      opts.push(`ROW_FORMAT=${def.rowFormat || 'DEFAULT'}`);
    }

    // 8. Rename TO last
    if (oldDef.name !== def.name) {
      clauses.push(`RENAME TO ${q(def.name)}`);
    }

    if (clauses.length === 0 && opts.length === 0) {
      return `-- No changes detected. Table is up to date.`;
    }

    const allClauses = [...clauses, ...opts].join(',\n  ');
    return `ALTER TABLE ${q(oldDef.name)}\n  ${allClauses};`;
  }
}
