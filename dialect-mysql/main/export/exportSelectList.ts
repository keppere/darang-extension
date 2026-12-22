import { RAW_SQL_MARKER } from '@host/shared/dialects/sqlValue';

/**
 * SELECT list for export that converts exotic types (sub-microsecond temporal,
 * BIGINT, JSON, spatial) to text expressions so driver cannot round or corrupt them.
 * Every column (including invisible columns) is explicitly projected by name.
 */
export function buildMysqlExportSelectList(
  columns: Array<{ name: string; type: string; isPeriodColumn?: boolean; isGenerated?: boolean }>,
  _keyCols: string[],
  quoteId: (n: string) => string,
  format: 'sql' | 'csv' | 'json' | 'connection' = 'sql'
): string {
  return columns
    .filter(c => !c.isPeriodColumn)
    .map(c => {
      const type = c.type.trim().toLowerCase();
      const qCol = quoteId(c.name);

      // TIMESTAMP: read as UNIX_TIMESTAMP(col) (DECIMAL(..,6)) so the value is
      // zone-independent UTC epoch seconds formatted to UTC wall-clock text in JS
      if (/^timestamp\b/i.test(type)) {
        return `UNIX_TIMESTAMP(${qCol}) AS ${qCol}`;
      }

      // Zone-free temporal types: keep microseconds and zero dates as exact strings
      if (/^(datetime|time|date|year)\b/i.test(type)) {
        return `CAST(${qCol} AS CHAR) AS ${qCol}`;
      }

      // BIGINT (signed and unsigned) exceed 2^53: read as text so driver doesn't round
      if (/^bigint\b/i.test(type)) {
        return `CAST(${qCol} AS CHAR) AS ${qCol}`;
      }

      // FLOAT: the server prints 6 significant digits and loading that text stores the neighbouring float.
      // Widened to a DOUBLE it prints exactly and parses back to the same float. `* 1e0` rather than
      // `+ 0e0`: IEEE -0 + 0 is +0, the product keeps the sign. CSV / JSON keep the readable 6 digits.
      if (/^float\b/i.test(type) && (format === 'sql' || format === 'connection')) {
        return `${qCol} * 1e0 AS ${qCol}`;
      }

      // BIT: the driver hands it over as a JS number, lossy above 2^53. As an unsigned integer a larger value
      // arrives as a decimal string, which `mysqlExactLiteral` writes as bare digits.
      if (/^bit\b/i.test(type) && (format === 'sql' || format === 'connection')) {
        return `CAST(${qCol} AS UNSIGNED) AS ${qCol}`;
      }

      // JSON: read as text for SQL/connection/JSON export so quotes stay intact;
      // in CSV, return bare column so driver yields object/value matching stringifyCellValue
      if (/^json\b/i.test(type)) {
        if (format === 'csv') {
          return qCol;
        }
        return `CAST(${qCol} AS CHAR) AS ${qCol}`;
      }

      // Spatial types: for SQL / connection emit raw geometry expression; for CSV / JSON bare identifier
      if (
        /^(geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection|geomcollection)\b/i.test(
          type
        )
      ) {
        if (format === 'sql' || format === 'connection') {
          return `CASE WHEN ${qCol} IS NULL THEN NULL ELSE CONCAT('${RAW_SQL_MARKER}ST_GeomFromWKB(0x', HEX(ST_AsBinary(${qCol})), ', ', ST_SRID(${qCol}), ')') END AS ${qCol}`;
        }
        return qCol;
      }

      return qCol;
    })
    .join(', ');
}

/**
 * Formats a UNIX_TIMESTAMP numeric/decimal string into UTC 'YYYY-MM-DD HH:MM:SS[.ffffff]' text.
 * 0 (or '0') represents the legacy zero timestamp '0000-00-00 00:00:00'.
 */
export function formatUnixTimestampToUtc(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const str = String(val).trim();
  if (str === '') return null;
  if (str === '0' || str === '0.000000') return '0000-00-00 00:00:00';
  const num = Number(str);
  if (Number.isNaN(num)) return str;
  if (num === 0) return '0000-00-00 00:00:00';

  const [secStr, fracStr] = str.split('.');
  const sec = parseInt(secStr, 10);
  const d = new Date(sec * 1000);
  if (Number.isNaN(d.getTime())) return str;

  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const base = `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  if (fracStr !== undefined && fracStr.length > 0) {
    return `${base}.${fracStr}`;
  }
  return base;
}
