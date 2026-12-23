import { sqlVariantLiteralExpression } from '@ext/dialect-mssql/shared/mssqlVariant';

/**
 * SELECT list that reads sub-millisecond temporal columns, money and wide decimals as exact text. tedious hands
 * `datetime2` / `time` / `datetimeoffset` over as JS Dates, which keep milliseconds only, so a dump
 * or transfer built from them would silently round 100ns values. Key columns are left alone: their
 * values seed the keyset cursor.
 */
export function buildMssqlExportSelectList(
  columns: Array<{ name: string; type: string; isPeriodColumn?: boolean }>,
  keyCols: string[],
  quoteId: (n: string) => string
): string {
  const keys = new Set(keyCols);
  return columns
    .filter(c => !c.isPeriodColumn)
    .map(c => {
      const type = c.type.trim().toLowerCase();
      if (!keys.has(c.name)) {
        if (/^datetime2\b|^time\b/.test(type)) {
          return `CONVERT(VARCHAR(40), ${quoteId(c.name)}, 126) AS ${quoteId(c.name)}`;
        }
        if (/^datetimeoffset\b/.test(type)) {
          // Style 121 keeps the stored offset ('... +07:00'); style 127 would restate it as UTC ('...Z').
          return `CONVERT(VARCHAR(40), ${quoteId(c.name)}, 121) AS ${quoteId(c.name)}`;
        }
        if (/^sql_variant\b/.test(type)) {
          return `${sqlVariantLiteralExpression(quoteId(c.name))} AS ${quoteId(c.name)}`;
        }
        // money (19 digits) and decimal/numeric beyond 15 digits do not fit a JavaScript number: as text
        // they restore exactly (an implicit conversion from the quoted literal), as numbers they round.
        if (/^(?:small)?money\b/.test(type)) {
          return `CONVERT(VARCHAR(40), ${quoteId(c.name)}, 2) AS ${quoteId(c.name)}`;
        }
        const dec = /^(?:decimal|numeric)\s*\(\s*(\d+)/.exec(type);
        if (dec && Number(dec[1]) > 15) {
          return `CONVERT(VARCHAR(60), ${quoteId(c.name)}) AS ${quoteId(c.name)}`;
        }
      }
      return quoteId(c.name);
    })
    .join(', ');
}
