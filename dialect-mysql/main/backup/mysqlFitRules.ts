import { releaseBefore, type FitRule, type ServerIdentity } from '@host/main/backup';

const isMysql = (id: ServerIdentity) => id.flavor === 'mysql';
const isMaria = (id: ServerIdentity) => id.flavor === 'mariadb';

export const MYSQL_FIT_RULES: readonly FitRule[] = [
  {
    feature: 'the utf8mb4_0900 collations (MySQL 8.0)',
    uses: /utf8mb4_0900_/i,
    missingOn: t => isMaria(t) || (isMysql(t) && releaseBefore(t, 8))
  },
  {
    feature: 'INVISIBLE columns (MySQL 8.0.23)',
    uses: /\bINVISIBLE\b/,
    kinds: ['table'],
    outcome: 'the column is an ordinary visible column there',
    missingOn: t => isMysql(t) && releaseBefore(t, 8)
  },
  {
    feature: 'CHECK constraints (MySQL 8.0.16)',
    uses: /\bCONSTRAINT\s+`[^`]+`\s+CHECK\s*\(/i,
    kinds: ['table'],
    outcome:
      'the destination accepts the table and drops the constraint, so it is not enforced there',
    missingOn: t => isMysql(t) && releaseBefore(t, 8, 0, 16)
  },
  {
    feature: 'descending key parts (MySQL 8.0)',
    uses: /\b(?:KEY|INDEX)\b[^\n]*\([^)]*[`)]\s+DESC\b/i,
    kinds: ['table'],
    outcome: 'the destination builds the index in ascending order instead',
    missingOn: t => (isMysql(t) && releaseBefore(t, 8)) || (isMaria(t) && releaseBefore(t, 10, 8))
  },
  {
    feature: 'functional key parts (MySQL 8.0.13)',
    uses: /\bKEY\b[^\n]*\(\(/,
    kinds: ['table'],
    missingOn: t => isMaria(t) || (isMysql(t) && releaseBefore(t, 8))
  },
  {
    feature: 'expression column defaults (MySQL 8.0.13)',
    uses: /\bDEFAULT\s*\(\(?/i,
    kinds: ['table'],
    missingOn: t => isMysql(t) && releaseBefore(t, 8)
  },
  {
    feature: 'common table expressions or window functions in a view (MySQL 8.0)',
    uses: /\bOVER\s*\(|\bWITH\b[\s\S]*?\bAS\s*\(/i,
    kinds: ['view'],
    missingOn: t => isMysql(t) && releaseBefore(t, 8)
  },
  {
    feature: 'the uca1400 collations (MariaDB 10.10)',
    uses: /uca1400/i,
    missingOn: t => !isMaria(t) || releaseBefore(t, 10, 10)
  },
  {
    feature: 'VECTOR columns (MySQL 9.0, MariaDB 11.7)',
    uses: /\bvector\s*\(/i,
    kinds: ['table'],
    missingOn: t => (isMysql(t) && releaseBefore(t, 9)) || (isMaria(t) && releaseBefore(t, 11, 7))
  }
];
