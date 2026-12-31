import type { DatabaseAdapter } from '@host/main/dialects';

/** What runs with the rights of the account that made it. A copy of it fails at its first use where that account is missing. */
const OWNED_OBJECTS = `
  SELECT 'view' AS kind, TABLE_NAME AS name, DEFINER AS definer FROM information_schema.VIEWS
    WHERE TABLE_SCHEMA = ? AND SECURITY_TYPE = 'DEFINER'
  UNION ALL SELECT 'trigger', TRIGGER_NAME, DEFINER FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?
  UNION ALL SELECT LOWER(ROUTINE_TYPE), ROUTINE_NAME, DEFINER FROM information_schema.ROUTINES
    WHERE ROUTINE_SCHEMA = ? AND SECURITY_TYPE = 'DEFINER'
  UNION ALL SELECT 'event', EVENT_NAME, DEFINER FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?`;

interface OwnedObject extends Record<string, unknown> {
  kind: string;
  name: string;
  definer: string;
}

/** A server takes `app@DB1` and `app@db1` for one account. In the user's name the case counts, and it may hold an `@` itself. */
const accountKey = (account: string) => {
  const at = account.lastIndexOf('@');
  return at < 0 ? account : account.slice(0, at) + account.slice(at).toLowerCase();
};

/** One line per account that the `copied` objects need and its server does not have. Throws where the login may not read the accounts. */
export async function missingDefinerNotes(
  target: DatabaseAdapter,
  database: string,
  copied: ReadonlySet<string>
): Promise<string[]> {
  const params = [database, database, database, database];
  const { rows } = await target.query<OwnedObject>(OWNED_OBJECTS, params, database);
  // Some servers keep the names of tables and views in lower case.
  const names = new Set([...copied].map(name => name.toLowerCase()));
  const objects = rows.filter(({ name, definer }) => definer && names.has(name.toLowerCase()));
  if (objects.length === 0) return [];
  const { rows: accounts } = await target.query<{ User: string; Host: string }>(
    'SELECT User, Host FROM mysql.user',
    [],
    database
  );
  const known = new Set(accounts.map(({ User, Host }) => accountKey(`${User}@${Host}`)));
  const byDefiner = new Map<string, string[]>();
  for (const { kind, name, definer } of objects) {
    // A MariaDB role has no host: it is `role@` in one place and `role` in the other.
    if (known.has(accountKey(definer)) || known.has(`${definer}@`)) continue;
    byDefiner.set(definer, [...(byDefiner.get(definer) ?? []), `${kind} ${name}`]);
  }
  return [...byDefiner].map(
    ([definer, names]) =>
      `The account ${definer} does not exist on the target, so ${names.length === 1 ? 'this' : 'these'} cannot run there: ` +
      `${names.join(', ')}. Create the account, or copy again with "Remove DEFINER".`
  );
}
