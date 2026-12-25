// ──────────────────────────────────────────────
// csvText.ts: the cells of one CSV record (RFC 4180 with any one-character delimiter).
// ──────────────────────────────────────────────

export const CSV_DELIMITERS = [',', ';', '\t', '|'] as const;

export type CsvRecord =
  | { readonly ok: true; readonly cells: readonly string[] }
  | { readonly ok: false; readonly problem: string };

/** The apostrophe that an export writes in front of a cell a spreadsheet would run as a formula. */
const GUARD_RE = /^'(?=[=+\-@\t\r])/;

export const hasFormulaGuard = (cell: string): boolean => GUARD_RE.test(cell);
export const withoutFormulaGuard = (cell: string): string => cell.replace(GUARD_RE, '');

/** `text` is a whole record as `recordSplitter.ts` cuts it, so every quoted cell in it is closed. */
export function readCsvRecord(text: string, delimiter: string): CsvRecord {
  const cells: string[] = [];
  let at = 0;
  for (;;) {
    let cell: string;
    if (text[at] === '"') {
      let end = text.indexOf('"', at + 1);
      while (end !== -1 && text[end + 1] === '"') end = text.indexOf('"', end + 2);
      if (end === -1) return { ok: false, problem: 'A quoted cell has no closing quote.' };
      cell = text.slice(at + 1, end).replaceAll('""', '"');
      at = end + 1;
      if (at < text.length && text[at] !== delimiter) {
        const problem = `Cell ${cells.length + 1} has text after its closing quote.`;
        return { ok: false, problem };
      }
    } else {
      const next = text.indexOf(delimiter, at);
      const end = next === -1 ? text.length : next;
      cell = text.slice(at, end);
      at = end;
    }
    cells.push(cell);
    if (at >= text.length) return { ok: true, cells };
    at++;
  }
}

/**
 * The delimiter that cuts the first record into the most cells; a comma when none does. `firstRecord` is asked for each,
 * because where a quoted cell starts, and so where the record ends, depends on the delimiter.
 */
export function bestDelimiter(firstRecord: (delimiter: string) => string): string {
  let best = ',';
  let most = 1;
  for (const delimiter of CSV_DELIMITERS) {
    const record = readCsvRecord(firstRecord(delimiter), delimiter);
    // Half of a quoted cell: this delimiter cuts through it.
    const cutsQuotes = record.ok && record.cells.some(cell => cell.split('"').length % 2 === 0);
    if (record.ok && !cutsQuotes && record.cells.length > most) {
      best = delimiter;
      most = record.cells.length;
    }
  }
  return best;
}
