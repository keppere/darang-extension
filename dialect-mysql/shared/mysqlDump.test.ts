import { describe, it, expect } from 'vitest';
import { buildMysqlEventDdl, formatMysqlDefiner, stripDefinerClause } from './mysqlDump';

describe('mysqlDump', () => {
  describe('stripDefinerClause', () => {
    it('strips DEFINER clause from CREATE VIEW', () => {
      const sql =
        'CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`localhost` SQL SECURITY DEFINER VIEW `v_simple` AS SELECT 1;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE ALGORITHM=UNDEFINED SQL SECURITY DEFINER VIEW `v_simple` AS SELECT 1;'
      );
    });

    it('strips DEFINER clause from CREATE PROCEDURE', () => {
      const sql =
        'CREATE DEFINER=`root`@`localhost` PROCEDURE `sp_test`()\nBEGIN\n  SELECT 1;\nEND;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE PROCEDURE `sp_test`()\nBEGIN\n  SELECT 1;\nEND;'
      );
    });

    it('strips DEFINER clause from CREATE FUNCTION', () => {
      const sql =
        'CREATE DEFINER=`root`@`localhost` FUNCTION `fn_test`(x INT) RETURNS int\nBEGIN\n  RETURN x + 1;\nEND;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE FUNCTION `fn_test`(x INT) RETURNS int\nBEGIN\n  RETURN x + 1;\nEND;'
      );
    });

    it('strips DEFINER clause from CREATE TRIGGER', () => {
      const sql =
        'CREATE DEFINER=`root`@`localhost` TRIGGER `trg_audit` BEFORE INSERT ON `tbl` FOR EACH ROW\nBEGIN\n  SET @a = 1;\nEND;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE TRIGGER `trg_audit` BEFORE INSERT ON `tbl` FOR EACH ROW\nBEGIN\n  SET @a = 1;\nEND;'
      );
    });

    it('strips DEFINER clause from CREATE EVENT', () => {
      const sql =
        'CREATE DEFINER=`root`@`localhost` EVENT `ev_test` ON SCHEDULE EVERY 1 YEAR DO BEGIN SELECT 1; END;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE EVENT `ev_test` ON SCHEDULE EVERY 1 YEAR DO BEGIN SELECT 1; END;'
      );
    });

    it('strips /*!50017 DEFINER=... */ comment form', () => {
      const sql =
        'CREATE /*!50017 DEFINER=`root`@`localhost`*/ TRIGGER `trg_audit` BEFORE INSERT ON `tbl` FOR EACH ROW BEGIN END;';
      expect(stripDefinerClause(sql)).toBe(
        'CREATE TRIGGER `trg_audit` BEFORE INSERT ON `tbl` FOR EACH ROW BEGIN END;'
      );
    });

    it('strips odd DEFINER names with doubled backticks and percent', () => {
      const sql = 'CREATE DEFINER=`we``ird`@`%` PROCEDURE `sp_weird`() BEGIN END;';
      expect(stripDefinerClause(sql)).toBe('CREATE PROCEDURE `sp_weird`() BEGIN END;');
    });

    it('strips DEFINER with CURRENT_USER or CURRENT_USER()', () => {
      expect(stripDefinerClause('CREATE DEFINER=CURRENT_USER PROCEDURE `p`() BEGIN END;')).toBe(
        'CREATE PROCEDURE `p`() BEGIN END;'
      );
      expect(stripDefinerClause('CREATE DEFINER=CURRENT_USER() PROCEDURE `p`() BEGIN END;')).toBe(
        'CREATE PROCEDURE `p`() BEGIN END;'
      );
    });

    it('strips single-quoted user/host and unquoted identifiers', () => {
      expect(
        stripDefinerClause("CREATE DEFINER='user name'@'localhost' PROCEDURE `p`() BEGIN END;")
      ).toBe('CREATE PROCEDURE `p`() BEGIN END;');
      expect(stripDefinerClause('CREATE DEFINER=admin@localhost PROCEDURE `p`() BEGIN END;')).toBe(
        'CREATE PROCEDURE `p`() BEGIN END;'
      );
    });

    it('leaves DDL without DEFINER untouched', () => {
      const sql = 'CREATE PROCEDURE `p`() BEGIN SELECT 1; END;';
      expect(stripDefinerClause(sql)).toBe(sql);
    });
  });
});

describe('buildMysqlEventDdl', () => {
  it('writes a one-shot event with the exact wall-clock time, the event time zone and no database qualifier', () => {
    const ddl = buildMysqlEventDdl({
      name: 'ev_once',
      body: 'INSERT INTO log VALUES (1);',
      type: 'ONE TIME',
      status: 'DISABLE',
      execute_at: '2035-01-01 00:00:00',
      timezone: 'SYSTEM',
      onCompletion: 'PRESERVE',
      definer: 'root@localhost'
    });
    expect(ddl).toContain("SET time_zone = 'SYSTEM';");
    expect(ddl).toContain(
      "CREATE DEFINER = `root`@`localhost` EVENT `ev_once` ON SCHEDULE AT '2035-01-01 00:00:00' ON COMPLETION PRESERVE DISABLE DO INSERT INTO log VALUES (1);;"
    );
    expect(ddl).not.toMatch(/T\d\d:\d\d|Z'/);
    expect(ddl.indexOf("SET time_zone = 'SYSTEM'")).toBeLessThan(ddl.indexOf('CREATE'));
    expect(ddl.trimEnd().endsWith('SET time_zone = @darang_dump_tz;')).toBe(true);
  });

  it('keeps STARTS and ENDS of a recurring event and escapes quotes in comment and names', () => {
    const ddl = buildMysqlEventDdl({
      name: 'we`ird',
      body: 'DO 1',
      type: 'RECURRING',
      status: 'ENABLE',
      interval_value: '1',
      interval_field: 'DAY',
      starts: '2026-01-01 03:00:00',
      ends: '2027-01-01 03:00:00',
      comment: "it's"
    });
    expect(ddl).toContain("EVERY 1 DAY STARTS '2026-01-01 03:00:00' ENDS '2027-01-01 03:00:00'");
    expect(ddl).toContain("COMMENT 'it''s'");
    expect(ddl).toContain('EVENT `we``ird`');
    expect(ddl).not.toContain('time_zone'); // no zone known: no session change
  });
});

describe('review follow-ups', () => {
  it('stripDefinerClause removes only the header clause, never text inside a body literal', () => {
    const ddl =
      "CREATE DEFINER=`root`@`localhost` PROCEDURE `p`() BEGIN SELECT 'DEFINER=root@localhost'; END";
    expect(stripDefinerClause(ddl)).toBe(
      "CREATE PROCEDURE `p`() BEGIN SELECT 'DEFINER=root@localhost'; END"
    );
    const commentForm = "/*!50017 DEFINER=`a`@`b`*/ /*!50003 TRIGGER t */ SELECT 'DEFINER=x@y'";
    expect(stripDefinerClause(commentForm)).toContain("'DEFINER=x@y'");
  });

  it('buildMysqlEventDdl escapes control characters in the comment', () => {
    const ddl = buildMysqlEventDdl({
      name: 'e',
      body: 'DO 1',
      type: 'RECURRING',
      interval_value: '1',
      interval_field: 'DAY',
      status: 'ENABLE',
      comment: 'a\nb\0c\rd'
    });
    expect(ddl).toContain("COMMENT 'a\\nb\\0c\\rd'");
  });
});

describe('formatMysqlDefiner', () => {
  it('quotes a bare user@host and keeps CURRENT_USER', () => {
    expect(formatMysqlDefiner('root@%')).toBe('`root`@`%`');
    expect(formatMysqlDefiner('CURRENT_USER()')).toBe('CURRENT_USER');
    expect(formatMysqlDefiner("'app'@'10.0.0.%'")).toBe('`app`@`10.0.0.%`');
  });

  it('never lets a crafted definer break out of its quoting', () => {
    const evil = '`evil`@`localhost`; DROP TABLE users; -- ';
    const out = formatMysqlDefiner(evil);
    expect(out.startsWith('`')).toBe(true);
    // every statement terminator stays inside a quoted identifier
    expect(out.replace(/`(?:[^`]|``)*`/g, '')).toBe('@');
    expect(formatMysqlDefiner('CURRENT_USER; DROP TABLE users; --')).toBe(
      '`CURRENT_USER; DROP TABLE users; --`'
    );
  });

  it('undoes doubled quotes and re-doubles backticks', () => {
    expect(formatMysqlDefiner("'o''brien'@'h'")).toBe("`o'brien`@`h`");
    expect(formatMysqlDefiner('`we``ird`@`h`')).toBe('`we``ird`@`h`');
  });

  it('splits on the last @ outside quotes', () => {
    expect(formatMysqlDefiner("'a@b'@'host'")).toBe('`a@b`@`host`');
  });
});
