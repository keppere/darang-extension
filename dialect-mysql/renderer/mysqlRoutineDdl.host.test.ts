// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import {
  parseMySQLFunction,
  buildMySQLFunctionDdl,
  buildParamList,
  parseParamList,
  normalizeRoutineDdl
} from './mysqlRoutineDdl';

describe('parseParamList', () => {
  it('splits on top-level commas only', () => {
    expect(parseParamList("amount DECIMAL(10,2), label ENUM('a,b','c')")).toEqual([
      { name: 'amount', type: 'DECIMAL(10,2)' },
      { name: 'label', type: "ENUM('a,b','c')" }
    ]);
  });

  it('handles backtick-quoted names and an IN mode prefix', () => {
    expect(parseParamList('IN `weird name` VARCHAR(20)')).toEqual([
      { name: 'weird name', type: 'VARCHAR(20)' }
    ]);
  });

  it('honours `` escapes inside a backtick-quoted parameter name', () => {
    expect(parseParamList('`col``name` INT, p2 TEXT')).toEqual([
      { name: 'col`name', type: 'INT' },
      { name: 'p2', type: 'TEXT' }
    ]);
  });
  it('handles double-quoted names and doubled "" escapes (ANSI_QUOTES)', () => {
    expect(parseParamList('"weird ""name""" VARCHAR(20), "p2" INT')).toEqual([
      { name: 'weird "name"', type: 'VARCHAR(20)' },
      { name: 'p2', type: 'INT' }
    ]);
  });
});

describe('parseMySQLFunction', () => {
  it('parses a SHOW CREATE FUNCTION created under ANSI_QUOTES', () => {
    const ddl = [
      'CREATE DEFINER="root"@"localhost" FUNCTION "fn_tricky"("p" INT, "label" VARCHAR(20))',
      'RETURNS VARCHAR(40)',
      'NOT DETERMINISTIC',
      'READS SQL DATA',
      'SQL SECURITY INVOKER',
      "COMMENT 'ansi quotes fn'",
      'BEGIN',
      '  RETURN CONCAT("label", \':\', "p");',
      'END'
    ].join('\n');

    const f = parseMySQLFunction(ddl);
    expect(f.name).toBe('fn_tricky');
    expect(f.params).toEqual([
      { name: 'p', type: 'INT' },
      { name: 'label', type: 'VARCHAR(20)' }
    ]);
    expect(f.returns).toBe('VARCHAR(40)');
    expect(f.deterministic).toBe(false);
    expect(f.dataAccess).toBe('READS SQL DATA');
    expect(f.sqlSecurity).toBe('INVOKER');
    expect(f.comment).toBe('ansi quotes fn');
    expect(f.body).toBe('BEGIN\n  RETURN CONCAT("label", \':\', "p");\nEND');
  });

  it('parses a db-qualified double-quoted function name with escaped quotes', () => {
    const f = parseMySQLFunction(
      'CREATE FUNCTION "my ""db"""."fn ""one"""("x" INT) RETURNS INT DETERMINISTIC RETURN "x"'
    );
    expect(f.name).toBe('fn "one"');
    expect(f.params).toEqual([{ name: 'x', type: 'INT' }]);
  });
  it('parses a SHOW CREATE FUNCTION result', () => {
    const ddl = [
      'CREATE DEFINER=`root`@`localhost` FUNCTION `add_tax`(amount DECIMAL(10,2), rate DECIMAL(4,2))',
      'RETURNS DECIMAL(10,2)',
      'DETERMINISTIC',
      'READS SQL DATA',
      'SQL SECURITY INVOKER',
      "COMMENT 'adds tax'",
      'BEGIN',
      '  RETURN amount * (1 + rate);',
      'END'
    ].join('\n');

    const f = parseMySQLFunction(ddl);
    expect(f.name).toBe('add_tax');
    expect(f.params).toEqual([
      { name: 'amount', type: 'DECIMAL(10,2)' },
      { name: 'rate', type: 'DECIMAL(4,2)' }
    ]);
    expect(f.returns).toBe('DECIMAL(10,2)');
    expect(f.deterministic).toBe(true);
    expect(f.dataAccess).toBe('READS SQL DATA');
    expect(f.sqlSecurity).toBe('INVOKER');
    expect(f.comment).toBe('adds tax');
    expect(f.body).toBe('BEGIN\n  RETURN amount * (1 + rate);\nEND');
  });

  it('keeps quoted values in an ENUM / SET return type (read from raw, not masked, text)', () => {
    const f = parseMySQLFunction(
      "CREATE FUNCTION `grade`(score INT) RETURNS ENUM('pass','fail')\nDETERMINISTIC\nRETURN IF(score >= 50, 'pass', 'fail')"
    );
    expect(f.returns).toBe("ENUM('pass','fail')");
    expect(f.body).toBe("RETURN IF(score >= 50, 'pass', 'fail')");
  });

  it('captures multi-word return types without truncating', () => {
    expect(
      parseMySQLFunction('CREATE FUNCTION `d`() RETURNS DOUBLE PRECISION DETERMINISTIC RETURN 1.0')
        .returns
    ).toBe('DOUBLE PRECISION');
    expect(
      parseMySQLFunction(
        'CREATE FUNCTION `s`() RETURNS CHARACTER VARYING(255) DETERMINISTIC RETURN ""'
      ).returns
    ).toBe('CHARACTER VARYING(255)');
  });

  it('detects NOT DETERMINISTIC and a single-RETURN body', () => {
    const f = parseMySQLFunction(
      'CREATE FUNCTION `rnd`() RETURNS INT NOT DETERMINISTIC RETURN FLOOR(RAND() * 100)'
    );
    expect(f.deterministic).toBe(false);
    expect(f.body).toBe('RETURN FLOOR(RAND() * 100)');
  });

  it('keeps what makes a MariaDB function an aggregate', () => {
    const body = 'BEGIN\n  LOOP FETCH GROUP NEXT ROW; END LOOP;\nEND';
    const f = parseMySQLFunction(
      `CREATE DEFINER=\`root\`@\`%\` AGGREGATE FUNCTION \`agg\`(x INT) RETURNS int(11)\n${body}`
    );
    expect(f).toMatchObject({ name: 'agg', isAggregate: true, body });
    expect(buildMySQLFunctionDdl(f, 'shop')).toMatch(/^CREATE AGGREGATE FUNCTION `shop`\.`agg`/);
  });

  it('reads a function that says nothing of DETERMINISTIC as one that is not', () => {
    expect(parseMySQLFunction('CREATE FUNCTION f() RETURNS INT RETURN 1').deterministic).toBe(
      false
    );
  });

  it('reads the whole body, whatever statement it is', () => {
    const body = (text: string) =>
      parseMySQLFunction(`CREATE FUNCTION f() RETURNS INT NO SQL\n${text}`).body;
    for (const text of ['top: BEGIN\n  RETURN 1;\nEND top', '/* why */ BEGIN RETURN 1; END'])
      expect(body(text)).toBe(text);
  });

  it('keeps quotes and backslashes in the comment', () => {
    const f = parseMySQLFunction(
      "CREATE FUNCTION f() RETURNS INT COMMENT 'it\\'s C:\\\\dir, no sql' RETURN 1"
    );
    expect(f).toMatchObject({ comment: "it's C:\\dir, no sql", dataAccess: 'CONTAINS SQL' });
    expect(buildMySQLFunctionDdl(f, 'shop')).toContain("COMMENT 'it''s C:\\\\dir, no sql'");
  });

  it('round-trips through build → parse', () => {
    const original = parseMySQLFunction(
      'CREATE FUNCTION `f`(p INT) RETURNS INT DETERMINISTIC CONTAINS SQL SQL SECURITY DEFINER\nBEGIN\n  RETURN p * 2;\nEND'
    );
    const rebuilt = parseMySQLFunction(buildMySQLFunctionDdl(original, 'shop'));
    expect(rebuilt).toEqual(original);
  });
});

describe('buildMySQLFunctionDdl', () => {
  it('assembles a qualified CREATE FUNCTION with characteristics', () => {
    const ddl = buildMySQLFunctionDdl(
      {
        name: 'add_one',
        isAggregate: false,
        params: [{ name: 'p', type: 'INT' }],
        returns: 'INT',
        deterministic: true,
        dataAccess: 'NO SQL',
        sqlSecurity: 'INVOKER',
        comment: "it's simple",
        body: 'BEGIN\n  RETURN p + 1;\nEND'
      },
      'shop'
    );
    expect(normalizeRoutineDdl(ddl)).toBe(
      [
        'CREATE FUNCTION `shop`.`add_one`(`p` INT)',
        'RETURNS INT',
        'DETERMINISTIC',
        'NO SQL',
        'SQL SECURITY INVOKER',
        "COMMENT 'it''s simple'",
        'BEGIN',
        '  RETURN p + 1;',
        'END'
      ].join('\n')
    );
  });

  it('buildParamList skips incomplete rows', () => {
    expect(
      buildParamList([
        { name: 'a', type: 'INT' },
        { name: '', type: 'INT' },
        { name: 'b', type: '' }
      ])
    ).toBe('`a` INT');
  });
});
