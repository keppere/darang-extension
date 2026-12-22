import {
  defineDialectCore,
  GENERIC_SQL_VALUE_STRATEGY,
  quoteDoubleQuoted,
  type DialectCore
} from '@host/shared/dialects';
import { ansiConnectionDefaults } from './caps/connectionDefaults';
import { ansiTerminology } from './caps/terminology';

export const ANSI_DIALECT_ID = 'ansi' as const;

export const ANSI_TYPE_KEYWORDS: readonly string[] = [
  'INTEGER',
  'SMALLINT',
  'BIGINT',
  'NUMERIC',
  'DECIMAL',
  'REAL',
  'DOUBLE PRECISION',
  'FLOAT',
  'VARCHAR',
  'CHARACTER VARYING',
  'CHAR',
  'CHARACTER',
  'CLOB',
  'BLOB',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'INTERVAL',
  'BOOLEAN',
  'BIT',
  'BIT VARYING'
];

// The fallback profile is the host defaults themselves, plus the few values no default can give.
export const ANSI_DIALECT: DialectCore<'ansi'> = defineDialectCore<'ansi'>({
  manifest: {
    id: ANSI_DIALECT_ID,
    label: 'SQL',
    version: '1.0.0',
    kind: 'dialect'
  },
  id: ANSI_DIALECT_ID,
  caps: {
    connection: { connectionShape: 'network' },
    connectionDefaults: ansiConnectionDefaults,
    export: { ddlTargetDialects: ['ansi'] },
    terminology: ansiTerminology,
    queryExecution: { rowModel: 'relational' }
  },
  sqlValue: GENERIC_SQL_VALUE_STRATEGY,
  previewBuilders: def => `CREATE TABLE ${quoteDoubleQuoted(def.name || 'table_name')} ();`,
  typeKeywords: ANSI_TYPE_KEYWORDS,
  isPrimaryIndex: index => Boolean(index.isPrimaryKey),
  settingsPage: {
    intro: 'Fallback profile for generic ANSI SQL.',
    terms: ['ansi', 'sql']
  },
  order: { navigator: 999, picker: 999, settings: 999 }
});
