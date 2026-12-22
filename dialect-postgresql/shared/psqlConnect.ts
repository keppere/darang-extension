import { DB_NAME, pickDbName } from '@host/shared/dialects/sqlSyntax';

/** psql `\c` / `\connect <db>` meta-command → the target database name, or null. */
export function parsePsqlConnect(line: string): string | null {
  return pickDbName(
    line.trim().match(new RegExp(String.raw`^\\c(?:onnect)?\s+(?:${DB_NAME})`, 'i'))
  );
}
