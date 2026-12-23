import type {
  TableDefinition,
  ColumnDefinition,
  ForeignKeyDefinition,
  IndexDefinition,
  RlsPolicyInfo
} from '@shared/types/query.types';
import { parsePostgresFormatType, canonicalizePostgresType } from './postgresTypeParsing';
import { stripPostgresDefaultCast } from './postgresDefaultValue';

// Built-in Postgres types the preview may safely upper-case. Anything not here (an enum,
// composite, domain, or range type the user created) is emitted verbatim so its case is kept.
// Multi-word spellings are matched as a whole against the upper-cased type string.
const PG_BUILTIN_TYPES = new Set([
  'SMALLINT',
  'INTEGER',
  'INT',
  'BIGINT',
  'SMALLSERIAL',
  'SERIAL',
  'BIGSERIAL',
  'NUMERIC',
  'DECIMAL',
  'REAL',
  'DOUBLE PRECISION',
  'MONEY',
  'FLOAT',
  'VARCHAR',
  'CHARACTER VARYING',
  'CHAR',
  'CHARACTER',
  'TEXT',
  'NAME',
  'DATE',
  'TIME',
  'TIMETZ',
  'TIMESTAMP',
  'TIMESTAMPTZ',
  'INTERVAL',
  'TIME WITHOUT TIME ZONE',
  'TIME WITH TIME ZONE',
  'TIMESTAMP WITHOUT TIME ZONE',
  'TIMESTAMP WITH TIME ZONE',
  'BOOLEAN',
  'BOOL',
  'JSON',
  'JSONB',
  'BYTEA',
  'BIT',
  'BIT VARYING',
  'VARBIT',
  'UUID',
  'INET',
  'CIDR',
  'MACADDR',
  'MACADDR8',
  'XML',
  'OID',
  'PG_LSN',
  'INT4RANGE',
  'INT8RANGE',
  'NUMRANGE',
  'TSRANGE',
  'TSTZRANGE',
  'DATERANGE',
  'INT4MULTIRANGE',
  'INT8MULTIRANGE',
  'NUMMULTIRANGE',
  'TSMULTIRANGE',
  'TSTZMULTIRANGE',
  'DATEMULTIRANGE',
  'POINT',
  'LINE',
  'LSEG',
  'BOX',
  'PATH',
  'POLYGON',
  'CIRCLE',
  'TSVECTOR',
  'TSQUERY',
  // internal / alias spellings the catalog also surfaces
  'INT2',
  'INT4',
  'INT8',
  'FLOAT4',
  'FLOAT8',
  'BPCHAR'
]);

/**
 * Render a column type for the preview: built-in types are upper-cased for a consistent look,
 * a user-created enum / composite / domain / range type keeps the exact case it was
 * introspected with (Postgres folds unquoted identifiers to lower case). A trailing `(len)` or
 * `[]` is ignored when classifying — `col.type` is normally the bare keyword, but be defensive.
 */
function renderPgTypeName(rawType: string): string {
  const trimmed = rawType.trim();
  const bare = trimmed
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\[\]$/, '')
    .trim();
  return PG_BUILTIN_TYPES.has(bare.toUpperCase()) ? trimmed.toUpperCase() : trimmed;
}

/** `ALTER TABLE … ENABLE ROW LEVEL SECURITY` + one `CREATE POLICY` per policy, for the SQL Code
 *  reference preview (P7). RLS is edited live in the RLS tab — this is display only. */
function buildRlsStatements(
  schemaAndTable: string,
  rls: { enabled: boolean; forced: boolean; policies: RlsPolicyInfo[] }
): string {
  const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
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

export function buildPostgresPreviewSQL(
  def: TableDefinition,
  mode: 'create' | 'edit',
  initialDefinition?: TableDefinition
): string {
  const q = (n: string) => `"${n.replace(/"/g, '""')}"`;
  const schemaAndTable = `${q(def.schema || 'public')}.${q(def.name)}`;

  // Render an index's column list: an expression entry is emitted verbatim in parens, a plain
  // column is quoted; a per-column DESC flag is appended. [P4]
  const indexColsSql = (idx: IndexDefinition) =>
    idx.columns
      .map((c, i) => {
        const base = idx.expressions?.[i] ? `(${c})` : q(c);
        return idx.descending?.[i] ? `${base} DESC` : base;
      })
      .join(', ');
  // The covering index INCLUDE clause, if any.
  const indexIncludeSql = (idx: IndexDefinition) =>
    idx.includeColumns && idx.includeColumns.length > 0
      ? ` INCLUDE (${idx.includeColumns.map(q).join(', ')})`
      : '';
  // The partial-index predicate, if any. [P5]
  const indexPredicateSql = (idx: IndexDefinition) =>
    idx.predicate?.trim() ? ` WHERE ${idx.predicate.trim()}` : '';
  // ` ON UPDATE …/ON DELETE …`, omitting NO ACTION — that's the Postgres default and spelling
  // it out is noise in the preview. [P21]
  const fkActionsSql = (fk: ForeignKeyDefinition) => {
    let s = '';
    if (fk.onUpdate && fk.onUpdate !== 'NO ACTION') s += ` ON UPDATE ${fk.onUpdate}`;
    if (fk.onDelete && fk.onDelete !== 'NO ACTION') s += ` ON DELETE ${fk.onDelete}`;
    return s;
  };
  // The referenced table's schema — a cross-schema FK (`REFERENCES sales.stores`) must not be
  // flattened to `public` (issue #104, P11-adjacent).
  const fkRefTable = (fk: ForeignKeyDefinition) =>
    `${q(fk.referencedSchema || 'public')}.${q(fk.referencedTable)}`;
  // True when two indexes differ in a way that needs a DROP + CREATE. Per-column flag arrays are
  // normalised first — an all-false `[false]` and `undefined` mean the same thing (a plain
  // ascending column index), and IndexList emits `undefined` while the adapter may emit either.
  const normFlags = (arr?: boolean[]) => (arr?.some(Boolean) ? arr : undefined);
  const indexDiffers = (a: IndexDefinition, b: IndexDefinition) =>
    a.unique !== b.unique ||
    (a.indexType ?? 'BTREE') !== (b.indexType ?? 'BTREE') ||
    JSON.stringify(a.columns) !== JSON.stringify(b.columns) ||
    JSON.stringify(a.includeColumns ?? []) !== JSON.stringify(b.includeColumns ?? []) ||
    JSON.stringify(normFlags(a.expressions)) !== JSON.stringify(normFlags(b.expressions)) ||
    JSON.stringify(normFlags(a.descending)) !== JSON.stringify(normFlags(b.descending)) ||
    (a.predicate ?? '').trim() !== (b.predicate ?? '').trim();

  const buildColSQL = (col: ColumnDefinition) => {
    // Postgres folds unquoted identifiers to lower case, so an enum / composite / domain type
    // name comes back from the catalog lower-cased. Only the built-in types get upper-cased for
    // the preview — a custom type is emitted exactly as it was introspected (P15).
    let colType = renderPgTypeName(col.type);
    const integerTypes = [
      'INT',
      'INTEGER',
      'SMALLINT',
      'BIGINT',
      'SERIAL',
      'BIGSERIAL',
      'SMALLSERIAL'
    ];
    // A true identity column keeps its base type and gets a GENERATED … AS IDENTITY clause
    // below; only a plain SERIAL-style auto-increment maps to the serial pseudo-types.
    if (col.isAutoIncrement && !col.identity) {
      if (colType === 'INTEGER' || colType === 'INT') {
        colType = 'SERIAL';
      } else if (colType === 'BIGINT') {
        colType = 'BIGSERIAL';
      } else if (colType === 'SMALLINT') {
        colType = 'SMALLSERIAL';
      }
    } else if (col.length && !integerTypes.includes(colType.toUpperCase())) {
      colType += `(${col.length})`;
    }
    if (col.isArray) colType += '[]';

    let line = `${q(col.name)} ${colType}`;

    if (col.isGenerated && col.generationExpression) {
      const kind = col.generationType === 'VIRTUAL' ? 'VIRTUAL' : 'STORED';
      line += ` GENERATED ALWAYS AS (${col.generationExpression}) ${kind}`;
    } else if (col.identity) {
      line += ` GENERATED ${col.identity} AS IDENTITY`;
      if (col.isUnique && !col.isPrimaryKey) line += ' UNIQUE';
    } else {
      // The SERIAL family always expands to "... NOT NULL DEFAULT nextval(...)" — an explicit
      // NULL here conflicts with that implicit NOT NULL and Postgres rejects it outright.
      const serialTypes = ['SERIAL', 'BIGSERIAL', 'SMALLSERIAL'];
      const isSerial = serialTypes.includes(colType);
      line += col.nullable && !isSerial ? ' NULL' : ' NOT NULL';
      // …and the SERIAL keyword *is* the DEFAULT — re-emitting `DEFAULT nextval(...)` is both
      // redundant and, once string-quoted below, invalid.
      const isSerialDefault = /^nextval\(/i.test(col.defaultValue?.trim() ?? '');
      if (
        col.defaultValue !== undefined &&
        col.defaultValue !== null &&
        col.defaultValue !== '' &&
        !(isSerial && isSerialDefault)
      ) {
        // A keyword only counts when it is not the start of a longer word ('null_value').
        const dv = col.defaultValue;
        // A character column takes its numbers and booleans as text: `DEFAULT 0` on a varchar is a
        // type error in PostgreSQL, `DEFAULT '0'` is what the source meant.
        const textual = /^(CHAR|CHARACTER|VARCHAR|TEXT|CITEXT|BPCHAR|NAME)\b/i.test(colType);
        const isRaw =
          /^NULL(?![A-Za-z0-9_])/i.test(dv) ||
          /^(CURRENT_TIMESTAMP|CURRENT_DATE|CURRENT_TIME|LOCALTIMESTAMP|LOCALTIME|NOW\()/i.test(
            dv
          ) ||
          dv === "''" ||
          (dv.startsWith('(') && dv.endsWith(')')) ||
          (!textual && (/^(TRUE|FALSE)(?![A-Za-z0-9_])/i.test(dv) || /^-?\d+(\.\d+)?$/.test(dv)));
        line += isRaw ? ` DEFAULT ${dv}` : ` DEFAULT '${dv.replace(/'/g, "''")}'`;
      }
      if (col.isUnique && !col.isPrimaryKey) {
        line += ' UNIQUE';
      }
    }
    return line;
  };

  if (mode === 'create') {
    const lines: string[] = [];
    for (const col of def.columns) {
      lines.push('  ' + buildColSQL(col));
    }
    const pkCols = def.columns.filter(c => c.isPrimaryKey);
    if (pkCols.length > 0) {
      lines.push(`  PRIMARY KEY (${pkCols.map(c => q(c.name)).join(', ')})`);
    }

    if (def.foreignKeys && def.foreignKeys.length > 0) {
      for (const fk of def.foreignKeys) {
        if (fk.columns.length > 0 && fk.referencedTable && fk.referencedColumns.length > 0) {
          const fkCols = fk.columns.map(c => q(c)).join(', ');
          const refCols = fk.referencedColumns.map(c => q(c)).join(', ');
          const fkLine = `  CONSTRAINT ${q(fk.name)} FOREIGN KEY (${fkCols}) REFERENCES ${fkRefTable(fk)} (${refCols})${fkActionsSql(fk)}`;
          lines.push(fkLine);
        }
      }
    }

    if (def.checks && def.checks.length > 0) {
      for (const chk of def.checks) {
        if (chk.expression.trim()) {
          lines.push(`  CONSTRAINT ${q(chk.name)} CHECK (${chk.expression})`);
        }
      }
    }

    if (def.exclusions && def.exclusions.length > 0) {
      for (const excl of def.exclusions) {
        if (excl.definition.trim()) {
          lines.push(`  CONSTRAINT ${q(excl.name)} EXCLUDE ${excl.definition}`);
        }
      }
    }

    const partitionClause = def.partitionBy?.trim()
      ? ` PARTITION BY ${def.partitionBy.trim()}`
      : '';
    let sql = `CREATE TABLE ${schemaAndTable} (\n${lines.join(',\n')}\n)${partitionClause};`;

    const nonPkIndexes = (def.indexes ?? []).filter(
      idx => !idx.isPrimary && idx.name.trim() && idx.columns.length > 0
    );
    if (nonPkIndexes.length > 0) {
      sql += '\n';
      for (const idx of nonPkIndexes) {
        const unique = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
        const method =
          idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType.toLowerCase()}` : '';
        sql += `\nCREATE ${unique} ${q(idx.name)} ON ${schemaAndTable}${method} (${indexColsSql(idx)})${indexIncludeSql(idx)}${indexPredicateSql(idx)};`;
      }
    }

    if (def.comment) {
      sql += `\n\nCOMMENT ON TABLE ${schemaAndTable} IS '${def.comment.replace(/'/g, "''")}';`;
    }
    for (const col of def.columns) {
      if (col.comment) {
        sql += `\nCOMMENT ON COLUMN ${schemaAndTable}.${q(col.name)} IS '${col.comment.replace(/'/g, "''")}';`;
      }
    }

    if (def.rls && (def.rls.enabled || def.rls.policies.length > 0)) {
      sql += '\n\n' + buildRlsStatements(schemaAndTable, def.rls);
    }

    return sql;
  } else {
    const oldDef = initialDefinition;
    if (!oldDef) {
      return `-- No initial table structure loaded to compute SQL diff.`;
    }

    const clauses: string[] = [];
    let renamesSql = '';
    const schemaAndOldTable = `${q(oldDef.schema || 'public')}.${q(oldDef.name)}`;

    const oldColMap = new Map(oldDef.columns.map(c => [c.name, c]));
    const newColByOriginal = new Map(def.columns.map(c => [c.originalName ?? c.name, c]));

    for (const old of oldDef.columns) {
      if (!newColByOriginal.has(old.name)) {
        clauses.push(`DROP COLUMN ${q(old.name)}`);
      }
    }

    for (const col of def.columns) {
      const origName = col.originalName ?? col.name;
      if (origName !== col.name && oldColMap.has(origName)) {
        renamesSql += `ALTER TABLE ${schemaAndOldTable} RENAME COLUMN ${q(origName)} TO ${q(col.name)};\n`;
        oldColMap.set(col.name, { ...oldColMap.get(origName)!, name: col.name });
        oldColMap.delete(origName);
      }
    }

    for (const col of def.columns) {
      const existingOld = oldColMap.get(col.name);

      if (!existingOld) {
        clauses.push(`ADD COLUMN ${buildColSQL(col)}`);
      } else if (
        existingOld.isGenerated ||
        col.isGenerated ||
        existingOld.identity ||
        col.identity
      ) {
        // Postgres rejects ALTER COLUMN TYPE / SET DEFAULT / SET NOT NULL on a generated or
        // identity column — reshaping one needs a manual DROP + ADD COLUMN. Leave it untouched
        // here so an unrelated edit elsewhere on the table still produces valid DDL (P2/P3).
        continue;
      } else {
        let colType = col.type.toUpperCase();
        const integerTypes = [
          'INT',
          'INTEGER',
          'SMALLINT',
          'BIGINT',
          'SERIAL',
          'BIGSERIAL',
          'SMALLSERIAL'
        ];
        if (col.length && !integerTypes.includes(colType)) colType += `(${col.length})`;
        if (col.isArray) colType += '[]';

        // existingOld.type is Postgres's own format_type() catalog spelling ("character
        // varying(50)", "timestamp with time zone"), a different shape/case than this app's
        // short dropdown name — parse and canonicalize it the same way the actual adapter
        // does before comparing, or every column looks "changed" on every edit.
        const parsedOld = parsePostgresFormatType(existingOld.type);
        let oldFullType = canonicalizePostgresType(parsedOld.baseType);
        if (
          (existingOld.length ?? parsedOld.length) &&
          !integerTypes.includes(oldFullType.toUpperCase())
        ) {
          oldFullType += `(${existingOld.length ?? parsedOld.length})`;
        }
        if (parsedOld.isArray) oldFullType += '[]';

        if (oldFullType !== colType) {
          clauses.push(`ALTER COLUMN ${q(col.name)} TYPE ${colType}`);
        }

        if (existingOld.nullable !== col.nullable) {
          if (col.nullable) {
            clauses.push(`ALTER COLUMN ${q(col.name)} DROP NOT NULL`);
          } else {
            clauses.push(`ALTER COLUMN ${q(col.name)} SET NOT NULL`);
          }
        }

        const oldDefault =
          existingOld.defaultValue !== undefined && existingOld.defaultValue !== null
            ? stripPostgresDefaultCast(existingOld.defaultValue)
            : existingOld.defaultValue;
        const newDefault = col.defaultValue;
        if (oldDefault !== newDefault) {
          if (newDefault === undefined || newDefault === '') {
            clauses.push(`ALTER COLUMN ${q(col.name)} DROP DEFAULT`);
          } else {
            const rawDefaults = ['CURRENT_TIMESTAMP', 'NOW()', 'NULL', 'TRUE', 'FALSE'];
            const isRaw =
              rawDefaults.some(r => newDefault.toUpperCase().startsWith(r)) ||
              /^-?\d/.test(newDefault);
            const valStr = isRaw ? newDefault : `'${newDefault}'`;
            clauses.push(`ALTER COLUMN ${q(col.name)} SET DEFAULT ${valStr}`);
          }
        }
      }
    }

    const oldPKs = oldDef.columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const newPKs = def.columns.filter(c => c.isPrimaryKey).map(c => c.name);
    const pkChanged = JSON.stringify(oldPKs.sort()) !== JSON.stringify(newPKs.sort());
    if (pkChanged) {
      if (oldPKs.length > 0) {
        clauses.push(`DROP CONSTRAINT ${q(oldDef.name + '_pkey')}`);
      }
      if (newPKs.length > 0) {
        clauses.push(`ADD PRIMARY KEY (${newPKs.map(n => q(n)).join(', ')})`);
      }
    }

    // Foreign Key changes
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
        clauses.push(`DROP CONSTRAINT ${q(name)}`);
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
        const fkClause = `ADD CONSTRAINT ${q(name)} FOREIGN KEY (${fkCols}) REFERENCES ${fkRefTable(newFk)} (${refCols})${fkActionsSql(newFk)}`;
        clauses.push(fkClause);
      }
    }

    // Check Constraint changes
    const oldChkMap = new Map((oldDef.checks ?? []).map(c => [c.name, c]));
    const newChkMap = new Map(
      (def.checks ?? []).filter(c => c.expression.trim()).map(c => [c.name, c])
    );

    for (const [name, oldChk] of oldChkMap) {
      const newChk = newChkMap.get(name);
      const hasChkDiff = !newChk || oldChk.expression !== newChk.expression;

      if (hasChkDiff) {
        clauses.push(`DROP CONSTRAINT ${q(name)}`);
      }
    }
    for (const [name, newChk] of newChkMap) {
      const oldChk = oldChkMap.get(name);
      const hasChkDiff = !oldChk || oldChk.expression !== newChk.expression;

      if (hasChkDiff) {
        clauses.push(`ADD CONSTRAINT ${q(name)} CHECK (${newChk.expression})`);
      }
    }

    // Exclusion Constraint changes
    const oldExclMap = new Map((oldDef.exclusions ?? []).map(e => [e.name, e]));
    const newExclMap = new Map(
      (def.exclusions ?? []).filter(e => e.definition.trim()).map(e => [e.name, e])
    );

    for (const [name, oldExcl] of oldExclMap) {
      const newExcl = newExclMap.get(name);
      const hasExclDiff = !newExcl || oldExcl.definition !== newExcl.definition;

      if (hasExclDiff) {
        clauses.push(`DROP CONSTRAINT ${q(name)}`);
      }
    }
    for (const [name, newExcl] of newExclMap) {
      const oldExcl = oldExclMap.get(name);
      const hasExclDiff = !oldExcl || oldExcl.definition !== newExcl.definition;

      if (hasExclDiff) {
        clauses.push(`ADD CONSTRAINT ${q(name)} EXCLUDE ${newExcl.definition}`);
      }
    }

    let sql = '';
    if (renamesSql) {
      sql += renamesSql + '\n';
    }

    if (clauses.length > 0) {
      sql += `ALTER TABLE ${schemaAndOldTable}\n  ${clauses.join(',\n  ')};\n`;
    }

    const oldIdxMap = new Map(
      (oldDef.indexes ?? [])
        .filter(i => !i.isPrimary && i.name.trim() && i.columns.length > 0)
        .map(i => [i.name, i])
    );
    const newIdxMap = new Map(
      (def.indexes ?? [])
        .filter(i => !i.isPrimary && i.name.trim() && i.columns.length > 0)
        .map(i => [i.name, i])
    );

    let indexQueries = '';
    for (const [name] of oldIdxMap) {
      if (!newIdxMap.has(name)) {
        indexQueries += `DROP INDEX IF EXISTS "public".${q(name)};\n`;
      }
    }

    for (const [name, idx] of newIdxMap) {
      const oldIdx = oldIdxMap.get(name);
      const hasIdxDiff = !oldIdx || indexDiffers(oldIdx, idx);

      if (hasIdxDiff) {
        if (oldIdx) {
          indexQueries += `DROP INDEX IF EXISTS "public".${q(name)};\n`;
        }
        const keyword = idx.unique ? 'UNIQUE INDEX' : 'INDEX';
        const method =
          idx.indexType && idx.indexType !== 'BTREE' ? ` USING ${idx.indexType.toLowerCase()}` : '';
        indexQueries += `CREATE ${keyword} ${q(name)} ON ${schemaAndOldTable}${method} (${indexColsSql(idx)})${indexIncludeSql(idx)}${indexPredicateSql(idx)};\n`;
      }
    }

    if (indexQueries) {
      sql += '\n' + indexQueries;
    }

    let commentQueries = '';
    if (def.comment !== undefined && def.comment !== oldDef.comment) {
      commentQueries += `COMMENT ON TABLE ${schemaAndOldTable} IS '${def.comment.replace(/'/g, "''")}';\n`;
    }
    for (const col of def.columns) {
      const oldCol = oldColMap.get(col.name);
      if (col.comment !== undefined && (!oldCol || col.comment !== oldCol.comment)) {
        commentQueries += `COMMENT ON COLUMN ${schemaAndOldTable}.${q(col.name)} IS '${col.comment.replace(/'/g, "''")}';\n`;
      }
    }

    if (commentQueries) {
      sql += '\n' + commentQueries;
    }

    if (oldDef.name !== def.name) {
      sql += `\nALTER TABLE ${schemaAndOldTable} RENAME TO ${q(def.name)};\n`;
    }

    // Row-level security is edited live in the RLS tab, not diffed here — append its current
    // state as a reference block so the SQL Code tab is a complete picture of the table (P7).
    const refRls = oldDef.rls;
    const rlsRef =
      refRls && (refRls.enabled || refRls.policies.length > 0)
        ? `-- Row-Level Security (current state — managed in the RLS tab)\n${buildRlsStatements(schemaAndOldTable, refRls)}`
        : '';

    if (!sql.trim()) {
      return rlsRef
        ? `-- No changes detected. Table is up to date.\n\n${rlsRef}`
        : `-- No changes detected. Table is up to date.`;
    }

    return (rlsRef ? `${sql.trim()}\n\n${rlsRef}` : sql).trim();
  }
}
