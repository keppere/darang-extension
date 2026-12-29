import type { FieldInfo } from '@shared/types/query.types';
import type { InsertScriptStrategy } from '@host/renderer/dialects';
import { isIntegerField, resolveBitValue } from '@host/renderer/gridValues';

const CANONICAL_INTEGER = /^-?(?:0|[1-9]\d*)$/;

/** SQL Server computed and rowversion columns: the server fills them, so they are never inserted. */
function isMssqlGeneratedField(f: FieldInfo): boolean {
  return f.isGenerated === true || /^(?:ROWVERSION|TIMESTAMP)$/i.test((f.type ?? '').trim());
}

/** Without an exponent, which SQL Server does not read as a decimal. */
function exactNumberText(value: number): string {
  const [digits, exponent] = String(value).split('e');
  if (exponent === undefined) return digits;
  const [whole, fraction = ''] = digits.split('.');
  // By its digits: `BigInt(1e23)` is 99999999999999991611392.
  if (Number(exponent) > 0) return whole + fraction.padEnd(Number(exponent), '0');
  const sign = whole.startsWith('-') ? '-' : '';
  return `${sign}0.${(whole.replace('-', '') + fraction).padStart(fraction.length - Number(exponent), '0')}`;
}

/**
 * A T-SQL literal for an INSERT script: `N'…'` for text (a plain `'…'` is read in the database's code page
 * and turns characters outside it into `?`), bare `0x…` for binary, 1/0 for bit.
 */
function mssqlInsertLiteral(val: unknown, typeStr: string | undefined, text: () => string): string {
  val = resolveBitValue(val, typeStr);
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? '1' : '0';
  const type = (typeStr ?? '').toUpperCase();
  // As text in every row: the grid holds some of a column's values as numbers and others as text, and a VALUES list of both
  // converts the text to the type of the numbers in it, which can be too small.
  if (typeof val === 'number' && !Number.isFinite(val)) return 'NULL';
  if (typeof val === 'number' && /^(?:DECIMAL|NUMERIC|MONEY|SMALLMONEY)/.test(type)) {
    return `N'${exactNumberText(val)}'`;
  }
  if (typeof val === 'number') return String(val);
  if (
    typeof val === 'string' &&
    /^BINARY|^VARBINARY|^IMAGE|^GEOGRAPHY|^GEOMETRY|^HIERARCHYID/.test(type) &&
    /^0x[0-9a-f]*$/i.test(val)
  ) {
    return val.length > 2 ? val : '0x';
  }
  if (isIntegerField(typeStr, 'mssql') && typeof val === 'string' && CANONICAL_INTEGER.test(val)) {
    return val;
  }
  return `N'${text().replace(/'/g, "''")}'`;
}

// SQL Server refuses an explicit value for a computed or rowversion column.
export const mssqlInsertScript: InsertScriptStrategy = {
  omitsField: isMssqlGeneratedField,
  literal: mssqlInsertLiteral,
  lossyFields: () => []
};
