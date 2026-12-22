/**
 * T-SQL that drops a foreign key only when both the table and the key exist.
 *
 * `ALTER TABLE t DROP CONSTRAINT IF EXISTS fk` still fails with Msg 4902 when `t` itself does not exist, and a
 * dump restored into an empty database has not created any table yet when this prologue runs.
 */
export function dropForeignKeyIfExists(
  qualifiedTable: string,
  qualifiedConstraint: string
): string {
  const tableLiteral = qualifiedTable.replace(/'/g, "''");
  return `IF OBJECT_ID(N'${tableLiteral}', N'U') IS NOT NULL ALTER TABLE ${qualifiedTable} DROP CONSTRAINT IF EXISTS ${qualifiedConstraint};`;
}
