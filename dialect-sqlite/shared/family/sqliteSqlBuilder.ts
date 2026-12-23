import type { TableDefinition, ColumnDefinition, IndexDefinition } from '@shared/types/query.types';

/** `CREATE [UNIQUE] INDEX` preview line — mirrors the adapter's `buildIndexSql`. */
function indexSql(tableName: string, idx: IndexDefinition): string {
  const unique = idx.unique ? 'UNIQUE ' : '';
  const cols = idx.columns
    .map((c, i) => {
      const name = idx.expressions?.[i] ? c : `"${c.replace(/"/g, '""')}"`;
      return idx.descending?.[i] ? `${name} DESC` : name;
    })
    .join(', ');
  const where = idx.predicate?.trim() ? ` WHERE ${idx.predicate.trim()}` : '';
  return `CREATE ${unique}INDEX "${idx.name}" ON "${tableName}" (${cols})${where};`;
}

export function buildSQLitePreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition
): string {
  // A composite primary key must be a table-level `PRIMARY KEY (…)` constraint — SQLite
  // rejects `PRIMARY KEY` on more than one column inline. Single-column PKs stay inline.
  const pkCols = def.columns.filter(c => c.isPrimaryKey);
  const compositePk = pkCols.length > 1;
  const withoutRowid = !!def.withoutRowid;

  const buildColSQL = (col: ColumnDefinition) => {
    const emitInlinePk = !compositePk && col.isPrimaryKey;

    // Keep a documented length (`VARCHAR(120)`) but never double it — the loaded type
    // string often already carries `(…)`.
    const typeStr = (col.type || 'TEXT').trim();
    const typeWithLen =
      col.length && !typeStr.includes('(') ? `${typeStr}(${col.length})` : typeStr;

    const parts: string[] = [`"${col.name}" ${typeWithLen}`];
    if (col.collation) {
      parts.push(`COLLATE ${col.collation}`);
    }

    if (col.isGenerated && col.generationExpression) {
      parts.push(
        `GENERATED ALWAYS AS (${col.generationExpression}) ${col.generationType || 'VIRTUAL'}`
      );
      if (!col.nullable) parts.push('NOT NULL');
    } else {
      if (emitInlinePk) {
        parts.push('PRIMARY KEY');
        // AUTOINCREMENT is forbidden on a WITHOUT ROWID table.
        if (col.isAutoIncrement && !withoutRowid) parts.push('AUTOINCREMENT');
      }
      if (!col.nullable && !emitInlinePk) parts.push('NOT NULL');
      if (col.defaultValue !== undefined && col.defaultValue !== null && col.defaultValue !== '') {
        parts.push(`DEFAULT ${col.defaultValue}`);
      }
      // Not `!emitInlinePk`: a composite-PK column arrives with isUnique=true (pk > 0) and
      // must not get a spurious per-column UNIQUE.
      if (col.isUnique && !col.isPrimaryKey) parts.push('UNIQUE');
    }
    return parts.join(' ');
  };

  const primaryKeyLine = compositePk
    ? `PRIMARY KEY (${pkCols.map(c => `"${c.name}"`).join(', ')})`
    : null;

  // `WITHOUT ROWID` / `STRICT` suffix after the closing `)`, comma-separated.
  const tableOptions = (() => {
    const opts: string[] = [];
    if (def.withoutRowid) opts.push('WITHOUT ROWID');
    if (def.strict) opts.push('STRICT');
    return opts.length > 0 ? ` ${opts.join(', ')}` : '';
  })();

  if (mode === 'create') {
    const lines: string[] = [];
    for (const col of def.columns) {
      lines.push('  ' + buildColSQL(col));
    }
    if (primaryKeyLine) lines.push('  ' + primaryKeyLine);

    // Foreign Keys
    if (def.foreignKeys && def.foreignKeys.length > 0) {
      for (const fk of def.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => `"${c}"`).join(', ');
          const refCols = fk.referencedColumns.map(c => `"${c}"`).join(', ');
          let fkLine = `  CONSTRAINT "${fk.name}" FOREIGN KEY (${fkCols}) REFERENCES "${fk.referencedTable}" (${refCols})`;
          if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') fkLine += ` ON UPDATE ${fk.onUpdate}`;
          if (fk.onDelete && fk.onDelete !== 'NO ACTION') fkLine += ` ON DELETE ${fk.onDelete}`;
          lines.push(fkLine);
        }
      }
    }

    // Check Constraints
    if (def.checks && def.checks.length > 0) {
      for (const chk of def.checks) {
        if (chk.expression.trim() && chk.enforced !== false) {
          lines.push(`  CONSTRAINT "${chk.name}" CHECK (${chk.expression})`);
        }
      }
    }

    let sql = `CREATE TABLE "${def.name}" (\n${lines.join(',\n')}\n)${tableOptions};`;

    // Non-PK indexes
    const nonPkIndexes = (def.indexes ?? []).filter(idx => !idx.isPrimary);
    if (nonPkIndexes.length > 0) {
      sql += '\n';
      for (const idx of nonPkIndexes) {
        sql += `\n${indexSql(def.name, idx)}`;
      }
    }
    return sql;
  } else {
    const oldDef = initialDefinition;
    if (!oldDef) {
      return `-- No initial table structure loaded to compute SQL diff.`;
    }

    // Mirrors SQLiteAdapter.editTable's `__darang_new_<name>_<Date.now()>`. The literal
    // stands in for the timestamp the adapter generates at run time, so this stays a
    // stable string the change-detector and the tests can compare.
    const buildName = `__darang_new_${def.name}_<timestamp>`;

    // Pair old → new by originalName, exactly as the adapter does. Matching on the raw
    // name (the previous behaviour) made every renamed column read as "dropped, and its
    // data with it" in this preview, while the actual migration carried the data across
    // — the preview was describing data loss that never happens.
    const newColByOriginal = new Map(def.columns.map(c => [c.originalName ?? c.name, c]));
    const copyPairs = oldDef.columns
      .map(oldCol => {
        const newCol = newColByOriginal.get(oldCol.name);
        return newCol && !newCol.isGenerated
          ? { oldColName: oldCol.name, newColName: newCol.name }
          : null;
      })
      .filter((p): p is { oldColName: string; newColName: string } => p !== null);

    const lines: string[] = [];
    for (const col of def.columns) {
      lines.push('  ' + buildColSQL(col));
    }
    if (primaryKeyLine) lines.push('  ' + primaryKeyLine);

    // Foreign Keys
    if (def.foreignKeys && def.foreignKeys.length > 0) {
      for (const fk of def.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => `"${c}"`).join(', ');
          const refCols = fk.referencedColumns.map(c => `"${c}"`).join(', ');
          let fkLine = `  CONSTRAINT "${fk.name}" FOREIGN KEY (${fkCols}) REFERENCES "${fk.referencedTable}" (${refCols})`;
          if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') fkLine += ` ON UPDATE ${fk.onUpdate}`;
          if (fk.onDelete && fk.onDelete !== 'NO ACTION') fkLine += ` ON DELETE ${fk.onDelete}`;
          lines.push(fkLine);
        }
      }
    }

    // Check Constraints
    if (def.checks && def.checks.length > 0) {
      for (const chk of def.checks) {
        if (chk.expression.trim() && chk.enforced !== false) {
          lines.push(`  CONSTRAINT "${chk.name}" CHECK (${chk.expression})`);
        }
      }
    }

    const tableColsStr = lines.join(',\n');

    /* Statement-for-statement the sequence SQLiteAdapter.editTable runs. The order is
       load-bearing and was previously inverted here: renaming the real name away first
       makes SQLite rewrite OTHER tables' REFERENCES clauses to follow it, pointing them
       at a temp name that then gets dropped. Building under a temp name and freeing the
       real name with a DROP (which triggers no such rewrite) before the single rename
       is what the adapter does, and what this now shows. */
    let sql = `-- SQLite recreate-table migration (mirrors what Save actually runs):\n`;
    sql += `PRAGMA foreign_keys = OFF;\n\n`;
    sql += `BEGIN TRANSACTION;\n\n`;
    sql += `-- 1. Build the new shape under a temporary name.\n`;
    sql += `CREATE TABLE "${buildName}" (\n${tableColsStr}\n)${tableOptions};\n\n`;

    if (copyPairs.length > 0) {
      const insertCols = copyPairs.map(p => `"${p.newColName}"`).join(', ');
      const selectCols = copyPairs.map(p => `"${p.oldColName}"`).join(', ');
      sql += `-- 2. Copy data across, pairing renamed columns old -> new.\n`;
      sql += `INSERT INTO "${buildName}" (${insertCols})\nSELECT ${selectCols} FROM "${oldDef.name}";\n\n`;
    }

    sql += `-- 3. Free the real name. A DROP (unlike a RENAME) does not rewrite other\n`;
    sql += `--    tables' REFERENCES clauses. This also drops any triggers on the table.\n`;
    sql += `DROP TABLE "${oldDef.name}";\n\n`;
    sql += `-- 4. Move the rebuilt table into place.\n`;
    sql += `ALTER TABLE "${buildName}" RENAME TO "${def.name}";\n`;

    const nonPkIndexes = (def.indexes ?? []).filter(idx => !idx.isPrimary);
    if (nonPkIndexes.length > 0) {
      sql += '\n-- 5. Re-create indexes.\n';
      for (const idx of nonPkIndexes) {
        sql += `${indexSql(def.name, idx)}\n`;
      }
    }

    /* Triggers can't be listed from here — the editor holds no trigger state — but
       leaving them out entirely read as "Save loses your triggers", which is the
       opposite of what happens: the adapter snapshots them from sqlite_master before
       step 3 and replays them here, failing the whole transaction if one can't be
       recreated. Say so rather than let the omission imply the loss. */
    sql += `\n-- 6. Replay any triggers that were defined on the table (captured verbatim\n`;
    sql += `--    before step 3). If one cannot be recreated the whole edit rolls back.\n`;
    sql += `\nCOMMIT;\n\n`;
    sql += `PRAGMA foreign_keys = ON;`;
    return sql;
  }
}
