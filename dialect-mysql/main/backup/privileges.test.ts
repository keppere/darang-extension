import { describe, it, expect } from 'vitest';
import {
  extractErrno,
  matchDatabasePattern,
  grantsCover,
  mayCreateDatabase,
  unseenKindWarnings,
  unprovenDropWarning,
  ROUTINE_PRIVILEGES,
  EVENT_PRIVILEGES,
  TRIGGER_PRIVILEGES,
  TABLE_PRIVILEGES,
  VIEW_PRIVILEGES,
  ERRNO_ABSENT_TABLE,
  ERRNO_ABSENT_TRIGGER,
  ERRNO_ACCESS_DENIED,
  ERRNO_DB_ACCESS_DENIED,
  ERRNO_TABLE_ACCESS_DENIED,
  ERRNO_NO_SUCH_ROUTINE,
  ERRNO_MARIADB_NO_SUCH_EVENT
} from './privileges';

describe('extractErrno', () => {
  it('matches errno constants to their expected values', () => {
    expect(ERRNO_ABSENT_TABLE).toBe(1146);
    expect(ERRNO_ABSENT_TRIGGER).toBe(1360);
    expect(ERRNO_ACCESS_DENIED).toBe(1227);
    expect(ERRNO_DB_ACCESS_DENIED).toBe(1044);
    expect(ERRNO_TABLE_ACCESS_DENIED).toBe(1142);
    expect(ERRNO_NO_SUCH_ROUTINE).toBe(1305);
    expect(ERRNO_MARIADB_NO_SUCH_EVENT).toBe(1539);
  });
  it('extracts errno from numeric errno property', () => {
    expect(extractErrno({ errno: 1146 })).toBe(1146);
    expect(extractErrno({ errno: '1360' })).toBe(1360);
  });

  it('extracts errno from code property', () => {
    expect(extractErrno({ code: 1044 })).toBe(1044);
    expect(extractErrno({ code: '1227' })).toBe(1227);
    expect(extractErrno({ code: 'ER_NO_SUCH_TABLE' })).toBe(1146);
    expect(extractErrno({ code: 'ER_TRG_DOES_NOT_EXIST' })).toBe(1360);
    expect(extractErrno({ code: 'ER_SPECIFIC_ACCESS_DENIED_ERROR' })).toBe(1227);
    expect(extractErrno({ code: 'ER_DBACCESS_DENIED_ERROR' })).toBe(1044);
    expect(extractErrno({ code: 'ER_TABLEACCESS_DENIED_ERROR' })).toBe(1142);
    expect(extractErrno({ code: 'ER_SP_DOES_NOT_EXIST' })).toBe(1305);
    expect(extractErrno({ code: 'ER_EVENT_DOES_NOT_EXIST' })).toBe(1539);
  });

  it('extracts errno from enriched message', () => {
    expect(
      extractErrno(
        new Error("Table 'shop.t' doesn't exist (ER_NO_SUCH_TABLE, 1146, SQLSTATE 42S02)")
      )
    ).toBe(1146);
    expect(
      extractErrno(
        new Error("Trigger 'trg' doesn't exist (ER_TRG_DOES_NOT_EXIST, 1360, SQLSTATE HY000)")
      )
    ).toBe(1360);
    expect(extractErrno(new Error('Access denied (1227)'))).toBe(1227);
    expect(extractErrno(new Error('Connection lost; errno: 1044'))).toBe(1044);
  });

  it('returns undefined for non-objects or errors without codes', () => {
    expect(extractErrno(null)).toBeUndefined();
    expect(extractErrno(undefined)).toBeUndefined();
    expect(extractErrno(new Error('something went wrong'))).toBeUndefined();
  });
});

describe('matchDatabasePattern', () => {
  it('handles exact database names', () => {
    expect(matchDatabasePattern('shop', 'shop')).toBe(true);
    expect(matchDatabasePattern('shop', 'other')).toBe(false);
  });

  it('strips backticks and double quotes', () => {
    expect(matchDatabasePattern('`shop`', 'shop')).toBe(true);
    expect(matchDatabasePattern('"shop"', 'shop')).toBe(true);
  });

  it('handles escaped underscores and wildcards', () => {
    // \_ in MySQL grants matches literal _
    expect(matchDatabasePattern('`darang\\_uat`', 'darang_uat')).toBe(true);
    expect(matchDatabasePattern('`darang\\_uat`', 'darang1uat')).toBe(false);

    // Unescaped _ matches any single char
    expect(matchDatabasePattern('`darang_uat`', 'darang_uat')).toBe(true);
    expect(matchDatabasePattern('`darang_uat`', 'darang1uat')).toBe(true);
    expect(matchDatabasePattern('`darang_uat`', 'darang12uat')).toBe(false);

    // % matches any sequence
    expect(matchDatabasePattern('`darang_%`', 'darang_uat')).toBe(true);
    expect(matchDatabasePattern('`darang_%`', 'darang_prod')).toBe(true);
    expect(matchDatabasePattern('`darang_%`', 'other')).toBe(false);

    // Escaped %
    expect(matchDatabasePattern('`test\\%db`', 'test%db')).toBe(true);
    expect(matchDatabasePattern('`test\\%db`', 'test123db')).toBe(false);
  });

  it('matches case-insensitively', () => {
    expect(matchDatabasePattern('`DARANG\\_UAT`', 'darang_uat')).toBe(true);
  });
});

describe('grantsCover', () => {
  it('recognizes global ALL PRIVILEGES', () => {
    const grants = ["GRANT ALL PRIVILEGES ON *.* TO 'root'@'localhost' WITH GRANT OPTION"];
    expect(grantsCover(grants, 'any_db', ROUTINE_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'any_db', EVENT_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'any_db', TRIGGER_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'any_db', TABLE_PRIVILEGES)).toBe(true);
  });

  it('recognizes database-level ALL PRIVILEGES', () => {
    const grants = ["GRANT ALL PRIVILEGES ON `darang\\_uat`.* TO 'u'@'%'"];
    expect(grantsCover(grants, 'darang_uat', ROUTINE_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'darang_uat', EVENT_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'other_db', EVENT_PRIVILEGES)).toBe(false);
  });

  it('recognizes specific database-level privileges', () => {
    const grants = [
      "GRANT SELECT, SHOW VIEW ON `darang\\_uat`.* TO 'u'@'%'",
      "GRANT TRIGGER ON `darang\\_uat`.* TO 'u'@'%'"
    ];
    expect(grantsCover(grants, 'darang_uat', TRIGGER_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'darang_uat', TABLE_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'darang_uat', VIEW_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'darang_uat', EVENT_PRIVILEGES)).toBe(false);
    expect(grantsCover(grants, 'darang_uat', ROUTINE_PRIVILEGES)).toBe(false);
  });

  it('recognizes routine privileges on wildcards', () => {
    const grants = ["GRANT EXECUTE, ALTER ROUTINE ON `darang_%`.* TO 'u'@'%'"];
    expect(grantsCover(grants, 'darang_uat', ROUTINE_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'darang_prod', ROUTINE_PRIVILEGES)).toBe(true);
    expect(grantsCover(grants, 'other', ROUTINE_PRIVILEGES)).toBe(false);
  });

  it('does not count table-level grants as database/global object privileges', () => {
    const grants = ["GRANT TRIGGER, SELECT ON `darang_uat`.`users` TO 'u'@'%'"];
    expect(grantsCover(grants, 'darang_uat', TRIGGER_PRIVILEGES)).toBe(false);
    expect(grantsCover(grants, 'darang_uat', ROUTINE_PRIVILEGES)).toBe(false);
  });

  it('returns false when grants list is empty or unrelated', () => {
    expect(grantsCover([], 'db', EVENT_PRIVILEGES)).toBe(false);
    expect(grantsCover(["GRANT USAGE ON *.* TO 'u'@'%'"], 'db', EVENT_PRIVILEGES)).toBe(false);
  });
});

describe('unprovenDropWarning', () => {
  it('formats warnings for singular and plural counts', () => {
    expect(unprovenDropWarning('trigger', 1)).toBe(
      '1 trigger on the destination was left in place: the source account cannot be shown to see it (it needs the TRIGGER privilege).'
    );
    expect(unprovenDropWarning('trigger', 3)).toBe(
      '3 triggers on the destination were left in place: the source account cannot be shown to see them (it needs the TRIGGER privilege).'
    );
    expect(unprovenDropWarning('event', 1)).toBe(
      '1 event on the destination was left in place: the source account cannot be shown to see it (it needs the EVENT privilege).'
    );
    expect(unprovenDropWarning('function', 2)).toBe(
      '2 functions on the destination were left in place: the source account cannot be shown to see them (it needs routine privileges such as EXECUTE or ALTER ROUTINE).'
    );
    expect(unprovenDropWarning('procedure', 1)).toBe(
      '1 procedure on the destination was left in place: the source account cannot be shown to see it (it needs routine privileges such as EXECUTE or ALTER ROUTINE).'
    );
    expect(unprovenDropWarning('table', 1)).toBe(
      '1 table on the destination was left in place: the source account cannot be shown to see it (it needs the SELECT privilege).'
    );
    expect(unprovenDropWarning('view', 2)).toBe(
      '2 views on the destination were left in place: the source account cannot be shown to see them (it needs the SHOW VIEW or SELECT privilege).'
    );
  });
});

describe('mayCreateDatabase', () => {
  it('reads the right from the server, the database or a pattern', () => {
    expect(mayCreateDatabase(['GRANT CREATE ON *.* TO `u`@`%`'], 'shop')).toBe(true);
    expect(mayCreateDatabase(['GRANT ALL PRIVILEGES ON `sho%`.* TO `u`@`%`'], 'shop')).toBe(true);
    expect(mayCreateDatabase(['GRANT CREATE ON `other`.* TO `u`@`%`'], 'shop')).toBe(false);
    expect(mayCreateDatabase(['GRANT USAGE ON *.* TO `u`@`%`'], 'shop')).toBe(false);
  });

  it('honours a right taken back for one database', () => {
    const grants = [
      'GRANT SELECT, CREATE ON *.* TO `u`@`%`',
      'REVOKE CREATE ON `shop`.* FROM `u`@`%`'
    ];
    expect(mayCreateDatabase(grants, 'shop')).toBe(false);
    expect(mayCreateDatabase(grants, 'other')).toBe(true);
  });

  it('reads the name of the database whole, whatever words are in it', () => {
    const grants = [
      'GRANT CREATE ON *.* TO `u`@`%`',
      'REVOKE CREATE ON `orders from 2025`.* FROM `u`@`%`'
    ];
    expect(mayCreateDatabase(grants, 'orders from 2025')).toBe(false);
    expect(mayCreateDatabase(['GRANT CREATE ON `go to x`.* TO `u`@`%`'], 'go to x')).toBe(true);
  });

  // As MySQL 8.0 answers with partial_revokes on: `%` and `_` in a name are then those characters.
  it('takes names literally on a server that takes rights back', () => {
    const grants = [
      'GRANT CREATE ON *.* TO `u`@`%`',
      'GRANT CREATE ON `nop%`.* TO `u`@`%`',
      'REVOKE CREATE ON `ax_b`.* FROM `u`@`%`',
      'REVOKE CREATE ON `nope`.* FROM `u`@`%`'
    ];
    expect(mayCreateDatabase(grants, 'nope')).toBe(false);
    expect(mayCreateDatabase(grants, 'ax_b')).toBe(false);
    expect(mayCreateDatabase(grants, 'axxb')).toBe(true);
  });

  it('lets a right on the database itself stand beside one taken back from the server-wide right', () => {
    const grants = [
      'GRANT SELECT, CREATE ON *.* TO `u`@`%`',
      'GRANT CREATE ON `shop`.* TO `u`@`%`',
      'REVOKE SELECT ON `shop`.* FROM `u`@`%`'
    ];
    expect(mayCreateDatabase(grants, 'shop')).toBe(true);
    expect(grantsCover(grants, 'shop', ['SELECT'])).toBe(false);
  });

  it('does not know without the grants', () => {
    expect(mayCreateDatabase(null, 'shop')).toBeNull();
  });
});

describe('unseenKindWarnings', () => {
  const reader = ['GRANT SELECT ON `shop`.* TO `u`@`%`'];

  it('names the kinds that are hidden', () => {
    expect(unseenKindWarnings(reader, 'shop', [])).toHaveLength(3);
  });

  it('names a kind of which only some can be seen, and not events, which are all seen or none', () => {
    const said = unseenKindWarnings(reader, 'shop', [
      { kind: 'trigger', name: 'tr', table: 't' },
      { kind: 'procedure', name: 'p' },
      { kind: 'event', name: 'e' }
    ]);
    expect(said).toEqual([
      expect.stringMatching(/may not see every routine/),
      expect.stringMatching(/may not see every trigger/)
    ]);
  });

  it('knows a right that was taken back for this database', () => {
    const grants = [
      'GRANT SELECT, EXECUTE, ALTER ROUTINE, EVENT, TRIGGER ON *.* TO `u`@`%`',
      'REVOKE SELECT, EXECUTE, ALTER ROUTINE, EVENT, TRIGGER ON `shop`.* FROM `u`@`%`'
    ];
    expect(unseenKindWarnings(grants, 'shop', [])).toHaveLength(3);
    expect(unseenKindWarnings(grants, 'other', [])).toEqual([]);
  });

  it('knows that SELECT on every database shows routines', () => {
    const said = unseenKindWarnings(['GRANT SELECT ON *.* TO `u`@`%`'], 'shop', []).join();
    expect(said).not.toMatch(/routines/);
    expect(said).toMatch(/triggers/);
  });

  it('says nothing to an account with every right, and that it is unknown without the grants', () => {
    expect(unseenKindWarnings(['GRANT ALL PRIVILEGES ON `shop`.* TO `u`@`%`'], 'shop', [])).toEqual(
      []
    );
    expect(unseenKindWarnings(null, 'shop', []).join()).toMatch(/could not be checked/);
  });
});
