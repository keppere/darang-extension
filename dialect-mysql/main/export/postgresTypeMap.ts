// Column types and defaults for a `CREATE TABLE` written for PostgreSQL from a MySQL table (`tableDdl.postgresql`).

export function mapMysqlToPostgresType(mysqlType: string): string {
  const lower = mysqlType.toLowerCase();
  if (lower.startsWith('datetime') || lower.startsWith('timestamp')) {
    return 'timestamp';
  }
  if (lower.startsWith('tinyint(1)') || lower === 'boolean' || lower === 'bool') {
    return 'boolean';
  }
  if (lower.startsWith('tinyint') || lower.startsWith('smallint')) {
    return 'smallint';
  }
  if (lower.startsWith('mediumint') || lower.startsWith('int')) {
    return 'integer';
  }
  if (lower.startsWith('double')) {
    return 'double precision';
  }
  if (lower.startsWith('float')) {
    return 'real';
  }
  if (lower.includes('blob') || lower.includes('binary')) {
    return 'bytea';
  }
  if (lower.startsWith('longtext') || lower.startsWith('mediumtext')) {
    return 'text';
  }
  return mysqlType;
}

export function mapMysqlToPostgresDefault(defVal: string, _colType: string): string {
  return defVal.trim();
}
