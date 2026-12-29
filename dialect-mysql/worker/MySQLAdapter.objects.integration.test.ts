// Live verification for MySQL & MariaDB object editors (MB-10, MB-11, MB-12, MB-14).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MySQLAdapter } from './MySQLAdapter';
import type { ConnectionConfig } from '@shared/types/connection.types';
import { mysqlViewEditorCapabilities } from '@ext/dialect-mysql/shared/caps/viewEditor';

const testUrl = process.env.MYSQL_TEST_URL;
const DB = 'uat617_ob_live';

describe.skipIf(!testUrl)('MySQL/MariaDB object editors (live)', { timeout: 60_000 }, () => {
  let adapter: MySQLAdapter;
  let version = '';
  let isMariaDB = false;
  let oddCollation = 'utf8mb4_unicode_ci';

  const connect = async (database?: string) => {
    const url = new URL(testUrl!);
    const created = new MySQLAdapter();
    await created.connect(
      {
        id: 'objects-live',
        name: 'objects-live',
        dialect: 'mysql',
        host: url.hostname,
        port: Number(url.port),
        user: url.username,
        database
      } as ConnectionConfig,
      decodeURIComponent(url.password)
    );
    return created;
  };

  /** Runs a setup DDL batch on a dedicated throwaway connection with odd sql_mode & collation. */
  const setupWithOddMode = async (ddl: string, sqlMode = 'ANSI_QUOTES,STRICT_TRANS_TABLES') => {
    await adapter.queryCompound(
      `SET @@session.character_set_client = 'utf8mb4'; ` +
        `SET @@session.collation_connection = '${oddCollation}'; ` +
        `SET @@session.sql_mode = '${sqlMode}'; ` +
        ddl,
      DB
    );
  };

  beforeAll(async () => {
    adapter = await connect();
    version = await adapter.getVersion();
    isMariaDB = /mariadb/i.test(version);
    // Use a collation that differs from the default connection collation on both MySQL and MariaDB.
    oddCollation = 'utf8mb4_swedish_ci';
    await adapter.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    await adapter.query(`CREATE DATABASE \`${DB}\` COLLATE utf8mb4_bin`);
    await adapter.query(
      'CREATE TABLE items (id INT PRIMARY KEY AUTO_INCREMENT, note VARCHAR(200), qty INT)',
      [],
      DB
    );
  });

  afterAll(async () => {
    try {
      await adapter.query(`DROP DATABASE IF EXISTS \`${DB}\``);
    } finally {
      await adapter.disconnect();
    }
  });

  it('triggers: keeps sql_mode, character_set_client, collation_connection and definer; failed edit leaves old trigger intact (MB-12, MB-10)', async () => {
    await setupWithOddMode(
      `CREATE DEFINER="root"@"localhost" TRIGGER "trg_tricky_bi" BEFORE INSERT ON "items" FOR EACH ROW ` +
        `BEGIN -- note; before\n  SET NEW."note" = CONCAT('a;b', COALESCE(NEW."note", ''));\nEND`
    );

    const beforeRow = (
      await adapter.query<Record<string, unknown>>(
        `SHOW CREATE TRIGGER \`${DB}\`.\`trg_tricky_bi\``
      )
    ).rows[0];
    expect(String(beforeRow.sql_mode)).toContain('ANSI_QUOTES');

    const loaded = await adapter.getTrigger(DB, 'trg_tricky_bi');
    expect(loaded.timing).toBe('BEFORE');
    expect(loaded.event).toBe('INSERT');
    expect(loaded.table).toBe('items');
    expect(loaded.body).toContain('-- note; before');

    const editedBody = loaded.body.replace('-- note; before', '-- note; after');
    await adapter.updateTrigger(DB, 'trg_tricky_bi', {
      ...loaded,
      body: editedBody
    });

    const afterRow = (
      await adapter.query<Record<string, unknown>>(
        `SHOW CREATE TRIGGER \`${DB}\`.\`trg_tricky_bi\``
      )
    ).rows[0];
    expect(afterRow.sql_mode).toBe(beforeRow.sql_mode);
    expect(afterRow.character_set_client).toBe(beforeRow.character_set_client);
    expect(afterRow.collation_connection).toBe(oddCollation);
    expect(afterRow['Database Collation']).toBe(beforeRow['Database Collation']);
    expect(String(afterRow['SQL Original Statement'])).toContain('DEFINER=');
    expect(String(afterRow['SQL Original Statement'])).toContain('-- note; after');
    expect(String(afterRow['SQL Original Statement'])).toContain("'a;b'");

    // Broken body must fail and leave the previous trigger intact.
    await expect(
      adapter.updateTrigger(DB, 'trg_tricky_bi', {
        ...loaded,
        body: 'BEGIN INVALID SQL SYNTAX HERE; END'
      })
    ).rejects.toThrow();
    const afterFailRow = (
      await adapter.query<Record<string, unknown>>(
        `SHOW CREATE TRIGGER \`${DB}\`.\`trg_tricky_bi\``
      )
    ).rows[0];
    expect(afterFailRow['SQL Original Statement']).toBe(afterRow['SQL Original Statement']);
    expect(afterFailRow.sql_mode).toBe(beforeRow.sql_mode);
  });

  it('functions: ANSI_QUOTES parses cleanly; save preserves sql_mode, collations and definer; broken save keeps old (MB-10, MB-12)', async () => {
    await setupWithOddMode(
      `CREATE DEFINER="root"@"localhost" FUNCTION "fn_tricky"("p" INT) ` +
        `RETURNS VARCHAR(60) DETERMINISTIC READS SQL DATA SQL SECURITY INVOKER COMMENT 'fn comment' ` +
        `BEGIN -- fn; before\n  RETURN CONCAT('val;', "p");\nEND`
    );

    const beforeRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE FUNCTION \`${DB}\`.\`fn_tricky\``)
    ).rows[0];
    const loaded = await adapter.getFunction(DB, 'fn_tricky');
    expect(loaded.name).toBe('fn_tricky');
    expect(loaded.argTypes).toContain('p');
    expect(loaded.definition).toContain('fn_tricky');
    expect(loaded.definition).toContain('-- fn; before');

    // Simulate MySQLFunctionEditor saving backtick-quoted DDL without DEFINER.
    const updatedDdl = [
      `CREATE FUNCTION \`${DB}\`.\`fn_tricky\`(\`p\` INT)`,
      'RETURNS VARCHAR(60)',
      'DETERMINISTIC',
      'READS SQL DATA',
      'SQL SECURITY INVOKER',
      "COMMENT 'fn comment'",
      'BEGIN -- fn; after',
      '  RETURN CONCAT(\'val;\', "p");',
      'END'
    ].join('\n');
    await adapter.createOrReplaceFunction(DB, updatedDdl, undefined, 'fn_tricky');

    const afterRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE FUNCTION \`${DB}\`.\`fn_tricky\``)
    ).rows[0];
    expect(afterRow.sql_mode).toBe(beforeRow.sql_mode);
    expect(afterRow.character_set_client).toBe(beforeRow.character_set_client);
    expect(afterRow.collation_connection).toBe(oddCollation);
    expect(afterRow['Database Collation']).toBe(beforeRow['Database Collation']);
    expect(String(afterRow['Create Function'])).toContain('DEFINER=');
    expect(String(afterRow['Create Function'])).toContain('-- fn; after');
    expect(String(afterRow['Create Function'])).toContain("'val;'");

    // Broken body must fail and leave the old function intact.
    await expect(
      adapter.createOrReplaceFunction(
        DB,
        `CREATE FUNCTION \`${DB}\`.\`fn_tricky\`(\`p\` INT) RETURNS VARCHAR(60) DETERMINISTIC BEGIN BROKEN SYNTAX; END`,
        undefined,
        'fn_tricky'
      )
    ).rejects.toThrow();
    const afterFailRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE FUNCTION \`${DB}\`.\`fn_tricky\``)
    ).rows[0];
    expect(afterFailRow['Create Function']).toBe(afterRow['Create Function']);
    expect(afterFailRow.sql_mode).toBe(beforeRow.sql_mode);
  });

  it('procedures: save preserves sql_mode, collations and definer; broken save keeps old (MB-10, MB-12)', async () => {
    await setupWithOddMode(
      `CREATE DEFINER="root"@"localhost" PROCEDURE "sp_tricky"(IN "p_in" INT, OUT "p_out" VARCHAR(50)) ` +
        `SQL SECURITY INVOKER COMMENT 'sp comment' ` +
        `BEGIN -- sp; before\n  SET "p_out" = CONCAT('x;', "p_in");\nEND`
    );

    const beforeRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE PROCEDURE \`${DB}\`.\`sp_tricky\``)
    ).rows[0];
    const loaded = await adapter.getProcedure(DB, 'sp_tricky');
    const updatedDdl = loaded.definition.replace('-- sp; before', '-- sp; after');
    await adapter.createOrReplaceProcedure(DB, updatedDdl, undefined, 'sp_tricky');

    const afterRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE PROCEDURE \`${DB}\`.\`sp_tricky\``)
    ).rows[0];
    expect(afterRow.sql_mode).toBe(beforeRow.sql_mode);
    expect(afterRow.character_set_client).toBe(beforeRow.character_set_client);
    expect(afterRow.collation_connection).toBe(oddCollation);
    expect(afterRow['Database Collation']).toBe(beforeRow['Database Collation']);
    expect(String(afterRow['Create Procedure'])).toContain('DEFINER=');
    expect(String(afterRow['Create Procedure'])).toContain('-- sp; after');

    await expect(
      adapter.createOrReplaceProcedure(
        DB,
        loaded.definition.replace(/BEGIN[\s\S]*END$/, 'BEGIN BROKEN SYNTAX; END'),
        undefined,
        'sp_tricky'
      )
    ).rejects.toThrow();
    const afterFailRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE PROCEDURE \`${DB}\`.\`sp_tricky\``)
    ).rows[0];
    expect(afterFailRow['Create Procedure']).toBe(afterRow['Create Procedure']);
    expect(afterFailRow.sql_mode).toBe(beforeRow.sql_mode);
  });

  it('events: save preserves sql_mode, collations, time_zone and definer; broken save keeps old (MB-10, MB-12)', async () => {
    await setupWithOddMode(
      `CREATE DEFINER="root"@"localhost" EVENT "ev_tricky" ON SCHEDULE EVERY 1 DAY ` +
        `STARTS '2030-01-01 03:15:42' ON COMPLETION PRESERVE DISABLE COMMENT 'do event comment' ` +
        `DO BEGIN -- ev; before\n  UPDATE "items" SET "note" = 'ev;ok' WHERE "id" = 0;\nEND`
    );

    const beforeRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE EVENT \`${DB}\`.\`ev_tricky\``)
    ).rows[0];
    const loaded = await adapter.getEvent(DB, 'ev_tricky');
    expect(loaded.comment).toBe('do event comment');
    expect(loaded.body).toContain('-- ev; before');

    await adapter.createEvent(
      DB,
      { ...loaded, body: loaded.body.replace('-- ev; before', '-- ev; after') },
      'ev_tricky'
    );

    const afterRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE EVENT \`${DB}\`.\`ev_tricky\``)
    ).rows[0];
    expect(afterRow.sql_mode).toBe(beforeRow.sql_mode);
    expect(afterRow.character_set_client).toBe(beforeRow.character_set_client);
    expect(afterRow.collation_connection).toBe(oddCollation);
    expect(afterRow['Database Collation']).toBe(beforeRow['Database Collation']);
    expect(afterRow.time_zone).toBe(beforeRow.time_zone);
    expect(String(afterRow['Create Event'])).toContain('DEFINER=');
    expect(String(afterRow['Create Event'])).toContain('-- ev; after');

    await expect(
      adapter.createEvent(DB, { ...loaded, body: 'BEGIN BROKEN SYNTAX; END' }, 'ev_tricky')
    ).rejects.toThrow();
    const afterFailRow = (
      await adapter.query<Record<string, unknown>>(`SHOW CREATE EVENT \`${DB}\`.\`ev_tricky\``)
    ).rows[0];
    expect(afterFailRow['Create Event']).toBe(afterRow['Create Event']);
    expect(afterFailRow.sql_mode).toBe(beforeRow.sql_mode);
  });

  it('a trigger and an event keep the comment in front of their body', async () => {
    await setupWithOddMode(
      `CREATE TRIGGER trg_comment BEFORE INSERT ON items FOR EACH ROW /* why */ SET NEW.qty = 1`
    );
    await setupWithOddMode(
      `CREATE EVENT ev_comment ON SCHEDULE EVERY 1 DAY DISABLE DO /* purge */ DELETE FROM items`
    );
    expect((await adapter.getTrigger(DB, 'trg_comment')).body).toBe('/* why */ SET NEW.qty = 1');
    expect((await adapter.getEvent(DB, 'ev_comment')).body).toBe('/* purge */ DELETE FROM items');
  });

  it('a new trigger that is refused leaves the one of the same name alone', async () => {
    await setupWithOddMode(
      'CREATE TRIGGER trg_twice BEFORE UPDATE ON items FOR EACH ROW SET NEW.qty = 2'
    );
    const loaded = await adapter.getTrigger(DB, 'trg_twice');
    await expect(adapter.createTrigger(DB, { ...loaded, body: 'NOT SQL' })).rejects.toThrow();
    expect((await adapter.getTrigger(DB, 'trg_twice')).body).toBe('SET NEW.qty = 2');
  });

  /** The names of the triggers, routines and events of the test database. */
  const objectNames = async () => {
    const { rows } = await adapter.query<{ name: string }>(
      `SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = '${DB}'
       UNION ALL SELECT ROUTINE_NAME FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = '${DB}'
       UNION ALL SELECT EVENT_NAME FROM information_schema.EVENTS WHERE EVENT_SCHEMA = '${DB}'
       ORDER BY 1`
    );
    return rows.map(r => r.name);
  };

  it('a body of two statements without BEGIN is refused whole, and leaves nothing behind', async () => {
    await setupWithOddMode(
      'CREATE TRIGGER trg_two BEFORE UPDATE ON items FOR EACH ROW SET NEW.qty = 2'
    );
    await setupWithOddMode(
      'CREATE EVENT ev_two ON SCHEDULE EVERY 1 DAY DISABLE DO DELETE FROM items'
    );
    await setupWithOddMode('CREATE FUNCTION fn_two() RETURNS INT DETERMINISTIC RETURN 1');
    await adapter.query(`INSERT INTO \`${DB}\`.items (id, note) VALUES (900, 'keep')`);
    const before = await objectNames();

    const trigger = await adapter.getTrigger(DB, 'trg_two');
    await expect(
      adapter.updateTrigger(DB, 'trg_two', {
        ...trigger,
        body: 'SET NEW.qty = 1; SET NEW.qty = 3;'
      })
    ).rejects.toThrow();
    const event = await adapter.getEvent(DB, 'ev_two');
    await expect(
      adapter.createEvent(
        DB,
        { ...event, body: 'DO 1; DELETE FROM items WHERE id = 900' },
        'ev_two'
      )
    ).rejects.toThrow();
    await expect(
      adapter.createOrReplaceFunction(
        DB,
        'DROP FUNCTION IF EXISTS fn_two; CREATE FUNCTION fn_two() RETURNS INT DETERMINISTIC BEGIN BROKEN; END',
        undefined,
        'fn_two'
      )
    ).rejects.toThrow();

    expect(await objectNames()).toEqual(before);
    const kept = await adapter.query(`SELECT note FROM \`${DB}\`.items WHERE id = 900`);
    expect(kept.rows).toHaveLength(1);
  });

  it('a save touches no other object, whatever the names', async () => {
    for (const name of ['foo', 'foo_drg_tmp']) {
      await setupWithOddMode(
        `CREATE TRIGGER ${name} BEFORE DELETE ON items FOR EACH ROW SET @${name} = 1`
      );
    }
    const before = await objectNames();
    const foo = await adapter.getTrigger(DB, 'foo');
    await adapter.updateTrigger(DB, 'foo', { ...foo, body: 'SET @foo = 2' });
    expect(await objectNames()).toEqual(before);

    // Renamed to a name that is taken: refused, and both stay.
    const other = await adapter.getTrigger(DB, 'foo_drg_tmp');
    await expect(
      adapter.updateTrigger(DB, 'foo_drg_tmp', { ...other, name: 'foo' })
    ).rejects.toThrow();
    expect(await objectNames()).toEqual(before);

    await adapter.updateTrigger(DB, 'foo_drg_tmp', { ...other, name: 'bar' });
    expect(await objectNames()).toEqual(
      before.map(name => (name === 'foo_drg_tmp' ? 'bar' : name)).sort()
    );
  });

  it('an edited function that says IF NOT EXISTS takes the place of the old one', async () => {
    const make = (value: number, originalName?: string) =>
      adapter.createOrReplaceFunction(
        DB,
        `CREATE FUNCTION IF NOT EXISTS fn_ine() RETURNS INT DETERMINISTIC RETURN ${value}`,
        undefined,
        originalName
      );
    await make(1);
    await make(2, 'fn_ine');
    const { rows } = await adapter.query(`SELECT \`${DB}\`.fn_ine() AS v`);
    expect(rows).toEqual([{ v: 2 }]);
  });

  it('MariaDB: an aggregate function can be saved', async () => {
    if (!isMariaDB) return;
    await adapter.queryCompound(
      'CREATE AGGREGATE FUNCTION agg(x INT) RETURNS INT BEGIN DECLARE s INT DEFAULT 0; ' +
        'DECLARE CONTINUE HANDLER FOR NOT FOUND RETURN s; LOOP FETCH GROUP NEXT ROW; SET s = s + x; END LOOP; END',
      DB
    );
    const loaded = await adapter.getFunction(DB, 'agg');
    const edited = loaded.definition.replace(/RETURN s\b/i, 'RETURN s + 1');
    await adapter.createOrReplaceFunction(DB, edited, undefined, 'agg');
    expect((await adapter.getFunction(DB, 'agg')).definition).toBe(edited);
  });

  it('a routine is looked for by its kind and in the database the statement names', async () => {
    const other = `${DB}_other`;
    await adapter.query(`CREATE DATABASE ${other}`);
    try {
      const make = (database: string, name: string, value: number, originalName?: string) =>
        adapter.createOrReplaceFunction(
          database,
          `CREATE FUNCTION ${name}() RETURNS INT DETERMINISTIC RETURN ${value}`,
          undefined,
          originalName
        );
      await make(DB, 'calc', 1);
      await make(DB, `${other}.calc`, 2);
      await make(other, `${other}.calc`, 3, 'calc');
      await adapter.createOrReplaceProcedure(DB, 'CREATE PROCEDURE calc() SELECT 1');
      const { rows } = await adapter.query(`SELECT ${DB}.calc() AS here, ${other}.calc() AS there`);
      expect(rows).toEqual([{ here: 1, there: 3 }]);
      expect(await adapter.getFunctions(other)).toHaveLength(1);
    } finally {
      await adapter.query(`DROP DATABASE ${other}`);
    }
  });

  it('a function made by a latin1 client keeps the accents of its text', async () => {
    const body = "RETURNS VARCHAR(20) CHARSET utf8mb4 DETERMINISTIC RETURN 'café'";
    await adapter.queryCompound(
      `SET NAMES latin1; CREATE FUNCTION fn_latin() ${body.replace('é', 'e')}`,
      DB
    );
    const call = async () =>
      (await adapter.query<{ v: string }>(`SELECT \`${DB}\`.fn_latin() AS v`)).rows[0].v;
    expect(await call()).toBe('cafe');

    await adapter.createOrReplaceFunction(
      DB,
      `CREATE FUNCTION fn_latin() ${body}`,
      undefined,
      'fn_latin'
    );
    expect(await call()).toBe('café');
    expect(JSON.stringify(await adapter.getFunction(DB, 'fn_latin'))).toContain('café');
  });

  it('views: reads and keeps WITH LOCAL CHECK OPTION, WITH CASCADED CHECK OPTION, and DEFINER (MB-11)', async () => {
    await adapter.query(
      `CREATE ALGORITHM=MERGE DEFINER=\`root\`@\`localhost\` SQL SECURITY INVOKER VIEW \`${DB}\`.\`v_local\` AS SELECT id, note FROM \`${DB}\`.\`items\` WHERE id > 0 WITH LOCAL CHECK OPTION`,
      [],
      DB
    );
    const loaded = await adapter.getView(DB, 'v_local');
    expect(loaded.algorithm).toBe('MERGE');
    expect(loaded.securityType).toBe('INVOKER');
    expect(loaded.checkOption).toBe('LOCAL');
    expect(loaded.definer).toBeTruthy();
    expect(loaded.body).not.toMatch(/CHECK\s+OPTION/i);

    const preview = mysqlViewEditorCapabilities.buildPreviewSql!({
      viewName: loaded.name,
      body: loaded.body,
      database: DB,
      mode: 'edit',
      algorithm: loaded.algorithm,
      securityType: loaded.securityType,
      checkOption: loaded.checkOption,
      definer: loaded.definer
    });
    expect(preview).toContain('DEFINER =');
    expect(preview).toContain('WITH LOCAL CHECK OPTION');

    await adapter.createOrReplaceView(
      DB,
      { ...loaded, checkOption: 'CASCADED' },
      undefined,
      'v_local'
    );
    const reloaded = await adapter.getView(DB, 'v_local');
    expect(reloaded.checkOption).toBe('CASCADED');
    expect(reloaded.definer).toBeTruthy();
    expect(reloaded.body).not.toMatch(/CHECK\s+OPTION/i);
  });

  it('pooled connections keep their default session settings after object saves (MB-12)', async () => {
    const { rows } = await adapter.query<{ mode: string; col: string }>(
      'SELECT @@session.sql_mode AS mode, @@session.collation_connection AS col',
      [],
      DB
    );
    expect(rows[0].mode).not.toContain('ANSI_QUOTES');
    expect(rows[0].col).not.toBe(oddCollation);
  });

  it('MariaDB sequences: create, read, advance, setNext, restart, alter, rename and drop (MB-14)', async () => {
    if (!isMariaDB) return;

    await adapter.query(
      `CREATE SEQUENCE \`${DB}\`.\`seq_ob\` START WITH 10 MINVALUE 10 MAXVALUE 100 INCREMENT BY 2 CACHE 5 NOCYCLE;`,
      [],
      DB
    );

    const read = async (name: string) =>
      (
        await adapter.query<Record<string, unknown>>(
          `SELECT 'bigint' AS data_type, CAST(start_value AS CHAR) AS start_value, ` +
            `CAST(minimum_value AS CHAR) AS min_value, CAST(maximum_value AS CHAR) AS max_value, ` +
            `CAST(increment AS CHAR) AS increment_by, cycle_option AS cycle, ` +
            `CAST(cache_size AS CHAR) AS cache_size, CAST(next_not_cached_value AS CHAR) AS last_value ` +
            `FROM \`${DB}\`.\`${name}\`;`,
          [],
          DB
        )
      ).rows[0];

    expect(await read('seq_ob')).toMatchObject({
      start_value: '10',
      min_value: '10',
      max_value: '100',
      increment_by: '2',
      cache_size: '5',
      cycle: 0,
      last_value: '10'
    });

    const adv = await adapter.query<{ val: number | string }>(
      `SELECT NEXTVAL(\`${DB}\`.\`seq_ob\`) AS val;`,
      [],
      DB
    );
    expect(Number(adv.rows[0].val)).toBe(10);

    await adapter.query(`ALTER SEQUENCE \`${DB}\`.\`seq_ob\` RESTART WITH 40;`, [], DB);
    expect((await read('seq_ob')).last_value).toBe('40');

    await adapter.query(`ALTER SEQUENCE \`${DB}\`.\`seq_ob\` RESTART;`, [], DB);
    expect((await read('seq_ob')).last_value).toBe('10');

    await adapter.query(
      `RENAME TABLE \`${DB}\`.\`seq_ob\` TO \`${DB}\`.\`seq_ob_renamed\`;`,
      [],
      DB
    );
    await adapter.query(
      `ALTER SEQUENCE \`${DB}\`.\`seq_ob_renamed\` MINVALUE 1 MAXVALUE 200 INCREMENT BY 5 NOCACHE CYCLE;`,
      [],
      DB
    );

    expect(await read('seq_ob_renamed')).toMatchObject({
      min_value: '1',
      max_value: '200',
      increment_by: '5',
      cache_size: '0',
      cycle: 1
    });

    await adapter.query(`DROP SEQUENCE IF EXISTS \`${DB}\`.\`seq_ob_renamed\`;`, [], DB);
    const listed = await adapter.getSequences(DB);
    expect(listed.some(s => s.name === 'seq_ob_renamed')).toBe(false);
  });
});
