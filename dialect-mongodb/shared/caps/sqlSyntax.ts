import type { CapsInput } from '@host/shared/dialects/defineDialectCore';
import { quoteDoubleQuoted } from '@host/shared/dialects/sqlSyntax';

const isoDate = (date: Date) => `ISODate("${date.toISOString()}")`;
const PLAIN_NAME = /^[A-Za-z_$][\w$]*$/;
const QUOTED_NAME = /^(["']).*\1$/;

// MongoDB has no SQL: running SQL files and EXPLAIN stay off.
export const mongoSqlSyntaxCapabilities: CapsInput<'sqlSyntax'> = {
  parameterForms: [],
  quoteIdentifier: quoteDoubleQuoted,
  timeMacros: {
    literal: isoDate,
    // A field of a filter: `db.orders.find({ $__timeFilter(at) })`.
    range: (field, from, to) => {
      const name =
        PLAIN_NAME.test(field) || QUOTED_NAME.test(field) ? field : JSON.stringify(field);
      return `${name}: { $gte: ${isoDate(from)}, $lte: ${isoDate(to)} }`;
    }
  }
};
