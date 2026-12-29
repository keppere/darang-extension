// The privileges on one routine or view. The server ties them to a name: they go with a dropped routine, and stay behind when
// an object gets another name.

import { errorMessage } from '@shared/utils/errors';
import type { MySQLAdapter } from './MySQLAdapter';

export interface MysqlGrants {
  /** Each gives one account back what it had. */
  statements: string[];
  /** Why they could not be read, if they could not. */
  warnings: string[];
}

interface GrantRow {
  host: string;
  user: string;
  privileges: string;
}

/** The names in the `mysql` tables that differ from the word a GRANT uses. */
const GRANT_WORDS: Record<string, string> = {
  'delete versioning rows': 'DELETE HISTORY'
};

const splitSet = (set: string): string[] => set.split(',').filter(Boolean);

function grantee(adapter: MySQLAdapter, { host, user }: GrantRow): string {
  // MariaDB: a role has no host, and the role of everybody is a keyword.
  if (adapter.isMariaDB && host === '') {
    return user === 'PUBLIC' ? user : adapter.quoteIdentifier(user);
  }
  return `${adapter.quoteIdentifier(user)}@${adapter.quoteIdentifier(host)}`;
}

/** `GRANT … ON target TO …`, with each privilege on `column` if there is one. */
function grantStatement(
  adapter: MySQLAdapter,
  row: GrantRow,
  target: string,
  column?: string
): string {
  const held = splitSet(row.privileges);
  const words = held
    .filter(privilege => privilege !== 'Grant')
    .map(privilege => GRANT_WORDS[privilege.toLowerCase()] ?? privilege.toUpperCase())
    .map(word => (column === undefined ? word : `${word} (${adapter.quoteIdentifier(column)})`));
  const option = held.includes('Grant') ? ' WITH GRANT OPTION' : '';
  return `GRANT ${words.join(', ') || 'USAGE'} ON ${target} TO ${grantee(adapter, row)}${option}`;
}

/** The grant tables can have names in lower case where the server folds them. */
const isName = (column: string): string =>
  `IF(@@lower_case_table_names, LOWER(${column}) = LOWER(?), ${column} = ?)`;

async function readGrants(what: string, read: () => Promise<string[]>): Promise<MysqlGrants> {
  try {
    return { statements: await read(), warnings: [] };
  } catch (err) {
    return {
      statements: [],
      warnings: [
        `This account may not read the permissions other accounts had on the ${what}, so they could not be kept. ` +
          `If any were given, they have to be given again. (${errorMessage(err)})`
      ]
    };
  }
}

/** What the accounts may do with the routine `name`, as statements for `newName`. */
export function readRoutineGrants(
  adapter: MySQLAdapter,
  kind: 'FUNCTION' | 'PROCEDURE',
  database: string,
  name: string,
  newName: string
): Promise<MysqlGrants> {
  const q = (n: string) => adapter.quoteIdentifier(n);
  return readGrants(`${kind.toLowerCase()} "${name}"`, async () => {
    const { rows } = await adapter.query<GrantRow>(
      `SELECT Host AS host, User AS user, CAST(Proc_priv AS CHAR) AS privileges
       FROM mysql.procs_priv WHERE ${isName('Db')} AND Routine_name = ? AND Routine_type = ?`,
      [database, database, name, kind]
    );
    return rows.map(row => grantStatement(adapter, row, `${kind} ${q(database)}.${q(newName)}`));
  });
}

/** What the accounts may do with the view `name` and its columns, as statements for `newName`. */
export function readViewGrants(
  adapter: MySQLAdapter,
  database: string,
  name: string,
  newName: string
): Promise<MysqlGrants> {
  const q = (n: string) => adapter.quoteIdentifier(n);
  const target = `TABLE ${q(database)}.${q(newName)}`;
  return readGrants(`view "${name}"`, async () => {
    const onView = await adapter.query<GrantRow>(
      `SELECT Host AS host, User AS user, CAST(Table_priv AS CHAR) AS privileges
       FROM mysql.tables_priv WHERE ${isName('Db')} AND ${isName('Table_name')} AND Table_priv <> ''`,
      [database, database, name, name]
    );
    const onColumns = await adapter.query<GrantRow & { columnName: string }>(
      `SELECT Host AS host, User AS user, Column_name AS columnName, CAST(Column_priv AS CHAR) AS privileges
       FROM mysql.columns_priv WHERE ${isName('Db')} AND ${isName('Table_name')}`,
      [database, database, name, name]
    );
    return [
      ...onView.rows.map(row => grantStatement(adapter, row, target)),
      ...onColumns.rows.map(row => grantStatement(adapter, row, target, row.columnName))
    ];
  });
}

/** Gives the privileges back, each on its own, and returns what the user has to know about the ones that could not be. */
export async function giveGrants(adapter: MySQLAdapter, grants: MysqlGrants): Promise<string[]> {
  const failed: string[] = [];
  for (const statement of grants.statements) {
    try {
      await adapter.query(statement);
    } catch (err) {
      failed.push(`${statement};\n-- ${errorMessage(err)}`);
    }
  }
  if (failed.length === 0) return grants.warnings;
  return [
    ...grants.warnings,
    `These permissions could not be given back. Another account can run:\n\n${failed.join('\n')}`
  ];
}
