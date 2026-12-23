// ──────────────────────────────────────────────
// mssqlTypes.ts — type mapping and column deduplication for SQL Server.
// ──────────────────────────────────────────────

import { TYPES } from 'tedious';
import type { Request } from 'tedious';
import type { TemporalKind } from '@shared/types/query.types';

/** A tedious parameter type (what `Request.addParameter` takes). `DataType` is not exported by tedious. */
export type TediousType = Parameters<Request['addParameter']>[1];

/**
 * Normalised mapping from declared SQL Server column types to tedious parameter types.
 */
export const TYPE_NAME_TO_TEDIOUS: Record<string, TediousType> = {
  bigint: TYPES.BigInt,
  binary: TYPES.Binary,
  bit: TYPES.Bit,
  char: TYPES.Char,
  date: TYPES.Date,
  datetime: TYPES.DateTime,
  datetime2: TYPES.DateTime2,
  datetimeoffset: TYPES.DateTimeOffset,
  decimal: TYPES.Decimal,
  float: TYPES.Float,
  image: TYPES.Image,
  int: TYPES.Int,
  money: TYPES.Money,
  nchar: TYPES.NChar,
  ntext: TYPES.NText,
  numeric: TYPES.Numeric,
  nvarchar: TYPES.NVarChar,
  real: TYPES.Real,
  smalldatetime: TYPES.SmallDateTime,
  smallint: TYPES.SmallInt,
  smallmoney: TYPES.SmallMoney,
  text: TYPES.Text,
  time: TYPES.Time,
  tinyint: TYPES.TinyInt,
  uniqueidentifier: TYPES.UniqueIdentifier,
  varbinary: TYPES.VarBinary,
  varchar: TYPES.VarChar,
  xml: TYPES.Xml
};

/**
 * Infer appropriate tedious parameter type from a JavaScript value.
 */
export function inferTediousType(val: unknown): { type: TediousType; value: unknown } {
  if (val === null || val === undefined) {
    return { type: TYPES.NVarChar, value: null };
  }
  if (typeof val === 'boolean') {
    return { type: TYPES.Bit, value: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      if (val >= -2147483648 && val <= 2147483647) {
        return { type: TYPES.Int, value: val };
      }
      return { type: TYPES.BigInt, value: val };
    }
    return { type: TYPES.Float, value: val };
  }
  if (typeof val === 'bigint') {
    return { type: TYPES.BigInt, value: val };
  }
  if (val instanceof Date) {
    return { type: TYPES.DateTime2, value: val };
  }
  if (Buffer.isBuffer(val)) {
    return { type: TYPES.VarBinary, value: val };
  }
  return { type: TYPES.NVarChar, value: String(val) };
}

/**
 * Map a declared SQL Server type name (e.g. from getColumns) to tedious TYPES.
 */
export function mapDeclaredTypeToTedious(typeName: string): TediousType {
  const baseType = typeName.trim().toLowerCase().split('(')[0];
  return TYPE_NAME_TO_TEDIOUS[baseType] ?? TYPES.NVarChar;
}

export interface MssqlParameterOptions {
  length?: number;
  precision?: number;
  scale?: number;
}

/**
 * Parses type options (length, precision, scale) from a declared SQL Server type string
 * (e.g. 'VARCHAR(50)', 'NVARCHAR(MAX)', 'DECIMAL(10,2)', 'DATETIME2(3)').
 * Returns undefined if no relevant options are present.
 */
export function parseDeclaredTypeOptions(declaredType: string): MssqlParameterOptions | undefined {
  const match = declaredType.trim().match(/\(([^)]+)\)/);
  if (!match) return undefined;

  const baseType = declaredType.trim().toLowerCase().split('(')[0];
  const inner = match[1].trim();

  switch (baseType) {
    case 'varchar':
    case 'char':
    case 'nvarchar':
    case 'nchar':
    case 'varbinary':
    case 'binary': {
      if (inner.toUpperCase() === 'MAX') {
        return { length: Infinity };
      }
      const len = parseInt(inner, 10);
      return !isNaN(len) ? { length: len } : undefined;
    }
    case 'decimal':
    case 'numeric': {
      const parts = inner.split(',').map(p => parseInt(p.trim(), 10));
      if (!isNaN(parts[0])) {
        return {
          precision: parts[0],
          scale: parts.length > 1 && !isNaN(parts[1]) ? parts[1] : 0
        };
      }
      return undefined;
    }
    case 'time':
    case 'datetime2':
    case 'datetimeoffset': {
      const scale = parseInt(inner, 10);
      return !isNaN(scale) ? { scale } : undefined;
    }
    case 'float': {
      const precision = parseInt(inner, 10);
      return !isNaN(precision) ? { precision } : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * Deduplicate column names and replace empty names with SSMS-style `(No column name)`.
 * Duplicates are suffixed with ` (2)`, ` (3)`, etc., resolving any potential collisions.
 */
export function dedupeColumnNames(names: string[]): string[] {
  const counts = new Map<string, number>();
  const result: string[] = [];
  const assigned = new Set<string>();

  for (const rawName of names) {
    const baseName = rawName === '' ? '(No column name)' : rawName;
    let candidate = baseName;
    let index = (counts.get(baseName) ?? 0) + 1;
    counts.set(baseName, index);

    if (index > 1) {
      candidate = `${baseName} (${index})`;
    }
    while (assigned.has(candidate)) {
      index++;
      candidate = `${baseName} (${index})`;
    }
    counts.set(baseName, index);
    assigned.add(candidate);
    result.push(candidate);
  }

  return result;
}

/**
 * Turn sys.types metadata (type name, max_length, precision, scale) into a display type string.
 *
 * Rules:
 * - max_length in sys.columns is in bytes.
 * - nvarchar / nchar length is max_length / 2 (or MAX for -1).
 * - varchar / char / varbinary / binary length is max_length (or MAX for -1).
 * - decimal / numeric format is DECIMAL(precision,scale).
 * - float format is FLOAT(precision) if precision != 53, else FLOAT.
 * - datetime2 / datetimeoffset / time format is TYPE(scale) when scale is defined.
 */
export function formatMssqlType(
  typeName: string,
  maxLength?: number,
  precision?: number,
  scale?: number
): string {
  const base = typeName.trim().toLowerCase().split('(')[0];
  switch (base) {
    case 'nvarchar':
    case 'nchar': {
      const len =
        maxLength === -1 ? 'MAX' : maxLength != null ? String(Math.floor(maxLength / 2)) : '';
      return len ? `${base.toUpperCase()}(${len})` : base.toUpperCase();
    }
    case 'varchar':
    case 'char':
    case 'varbinary':
    case 'binary': {
      const len = maxLength === -1 ? 'MAX' : maxLength != null ? String(maxLength) : '';
      return len ? `${base.toUpperCase()}(${len})` : base.toUpperCase();
    }
    case 'decimal':
    case 'numeric': {
      if (precision != null && scale != null) {
        return `${base.toUpperCase()}(${precision},${scale})`;
      }
      if (precision != null) {
        return `${base.toUpperCase()}(${precision})`;
      }
      return base.toUpperCase();
    }
    case 'float': {
      if (precision != null && precision !== 53) {
        return `FLOAT(${precision})`;
      }
      return 'FLOAT';
    }
    case 'datetime2':
    case 'datetimeoffset':
    case 'time': {
      if (scale != null) {
        return `${base.toUpperCase()}(${scale})`;
      }
      return base.toUpperCase();
    }
    default:
      return base.toUpperCase();
  }
}

/**
 * Mapping from tedious runtime column type names (TYPES.* and col.type.name)
 * to proper SQL keyword display names.
 */
export const TEDIOUS_TYPE_TO_SQL_DISPLAY: Record<string, string> = {
  tinyint: 'TINYINT',
  smallint: 'SMALLINT',
  int: 'INT',
  intn: 'INT',
  bigint: 'BIGINT',
  bit: 'BIT',
  bitn: 'BIT',
  decimal: 'DECIMAL',
  decimaln: 'DECIMAL',
  numeric: 'NUMERIC',
  numericn: 'NUMERIC',
  float: 'FLOAT',
  floatn: 'FLOAT',
  real: 'REAL',
  money: 'MONEY',
  moneyn: 'MONEY',
  smallmoney: 'SMALLMONEY',
  datetime: 'DATETIME',
  datetimen: 'DATETIME',
  smalldatetime: 'SMALLDATETIME',
  datetime2: 'DATETIME2',
  datetimeoffset: 'DATETIMEOFFSET',
  date: 'DATE',
  time: 'TIME',
  char: 'CHAR',
  varchar: 'VARCHAR',
  nchar: 'NCHAR',
  nvarchar: 'NVARCHAR',
  text: 'TEXT',
  ntext: 'NTEXT',
  binary: 'BINARY',
  varbinary: 'VARBINARY',
  image: 'IMAGE',
  uniqueidentifier: 'UNIQUEIDENTIFIER',
  xml: 'XML',
  variant: 'SQL_VARIANT',
  tvp: 'TVP',
  null: 'NULL'
};

/**
 * Converts a tedious runtime column type name to its standard SQL keyword display name.
 * If udtTypeName is provided (e.g. from column udtInfo or catalog), it is preferred for UDT types.
 */
/**
 * The nullable wire types name every size alike (`IntN` is tinyint to bigint): the column's byte length says which
 * (1.6.0 UAT R-3: a bigint column was headed INT).
 */
const SIZED_NAMES: Record<string, Record<number, string>> = {
  intn: { 1: 'TINYINT', 2: 'SMALLINT', 4: 'INT', 8: 'BIGINT' },
  floatn: { 4: 'REAL', 8: 'FLOAT' },
  moneyn: { 4: 'SMALLMONEY', 8: 'MONEY' },
  datetimen: { 4: 'SMALLDATETIME', 8: 'DATETIME' }
};

export function tediousRuntimeTypeToDisplayName(
  colTypeOrName: string | { name?: string } | undefined,
  udtTypeName?: string,
  dataLength?: number
): string {
  const rawName =
    typeof colTypeOrName === 'string'
      ? colTypeOrName
      : typeof colTypeOrName?.name === 'string'
        ? colTypeOrName.name
        : '';

  const normalized = rawName.trim().toLowerCase();
  if (normalized === 'udt') {
    return udtTypeName ? udtTypeName.toUpperCase() : 'UDT';
  }

  const sized = dataLength === undefined ? undefined : SIZED_NAMES[normalized]?.[dataLength];
  if (sized) return sized;

  const mapped = TEDIOUS_TYPE_TO_SQL_DISPLAY[normalized];
  if (mapped) {
    return mapped;
  }

  if (rawName) {
    return rawName.toUpperCase();
  }

  return 'UNKNOWN';
}

/** What a result column means for display: datetimeoffset is an instant; the other date/time types are wall clocks. */
export function mssqlTemporalKind(col: {
  typeName?: string;
  type?: { name?: string };
}): TemporalKind | undefined {
  switch ((col.typeName ?? col.type?.name ?? '').trim().toLowerCase()) {
    case 'datetimeoffset':
      return 'instant';
    case 'datetime':
    case 'datetimen':
    case 'datetime2':
    case 'smalldatetime':
      return 'wallclock';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    default:
      return undefined;
  }
}

export interface MssqlLossyResult {
  isLossy: boolean;
  lossyReason?: string;
}

/**
 * Flags columns that suffer fidelity loss through tedious's JavaScript conversions (D10).
 * - decimal/numeric with precision > 15 (lossy JS numbers)
 * - datetime2/time with scale > 3 (lossy JS Date millisecond limit)
 * - datetimeoffset (timezone offset lost in JS Date)
 */
export function checkMssqlLossyType(col: {
  typeName?: string;
  type?: { name?: string };
  precision?: number;
  scale?: number;
  /** Bytes: tells smallmoney (4) from money (8) when the driver reports both as MoneyN. */
  dataLength?: number;
}): MssqlLossyResult {
  const rawType = (col.typeName ?? col.type?.name ?? '').trim().toLowerCase();

  if (
    rawType === 'decimal' ||
    rawType === 'decimaln' ||
    rawType === 'numeric' ||
    rawType === 'numericn'
  ) {
    if (col.precision != null && col.precision > 15) {
      return {
        isLossy: true,
        lossyReason: 'Values with precision > 15 may lose precision in JavaScript numbers'
      };
    }
  } else if ((rawType === 'money' || rawType === 'moneyn') && col.dataLength !== 4) {
    // money holds up to 19 digits (922337203685477.5807); a JavaScript number keeps about 15-17.
    return {
      isLossy: true,
      lossyReason: 'money values near its limits may lose digits in JavaScript numbers'
    };
  } else if (rawType === 'datetime2' || rawType === 'time') {
    if (col.scale != null && col.scale > 3) {
      return {
        isLossy: true,
        lossyReason: 'Sub-millisecond digits (scale > 3) are lost in JavaScript Date'
      };
    }
  } else if (rawType === 'datetimeoffset') {
    return {
      isLossy: true,
      lossyReason: 'Timezone offset is lost in JavaScript Date conversion'
    };
  }

  return { isLossy: false };
}
