import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MySQLAdapter } from './MySQLAdapter';
import { objectSettings } from './mysqlObjectSave';

const STORED = {
  sqlMode: 'ANSI_QUOTES',
  characterSetClient: 'utf8mb4',
  collationConnection: 'utf8mb4_bin',
  definer: 'root@localhost'
};
const SETTINGS = [
  "SET @@session.character_set_client = 'utf8mb4'",
  "SET @@session.collation_connection = 'utf8mb4_bin'",
  "SET @@session.sql_mode = 'ANSI_QUOTES'"
];
const OLD = 'CREATE DEFINER="root"@"localhost" PROCEDURE "p"() SELECT 1';
const NEW = 'CREATE PROCEDURE `p`() SELECT 2';

describe('saving a trigger, routine or event', () => {
  let adapter: MySQLAdapter;
  /** The objects of the server: name → the statement that made it. */
  let objects: Map<string, string>;
  let sent: string[];
  /** Says why the server refuses a statement, if it does. */
  let refusal: (sql: string) => string | undefined;

  const run = async (sql: string) => {
    sent.push(sql);
    const reason = refusal(sql);
    if (reason) throw new Error(reason);
    const name = /(?:PROCEDURE|TRIGGER|EVENT)(?: IF EXISTS)? (?:`shop`\.)?[`"]([^`"]+)/.exec(
      sql
    )?.[1];
    if (/^CREATE/.test(sql) && name) {
      if (objects.has(name)) throw new Error(`${name} already exists`);
      objects.set(name, sql);
    } else if (/^DROP/.test(sql) && name) {
      objects.delete(name);
    } else if (/^SHOW CREATE/.test(sql)) {
      const ddl = objects.get(name!) ?? null;
      return [{ 'Create Procedure': ddl, 'SQL Original Statement': ddl, 'Create Event': ddl }];
    }
    return [];
  };

  beforeEach(() => {
    adapter = new MySQLAdapter();
    objects = new Map([['p', OLD]]);
    sent = [];
    refusal = () => undefined;
    vi.spyOn(adapter, 'query').mockImplementation(async (sql, params) => {
      const isLookup = sql.includes('information_schema');
      const rows = isLookup
        ? params?.some(value => objects.has(String(value)))
          ? [STORED]
          : []
        : await run(sql);
      return { rows: rows as never[], fields: [], executionTimeMs: 0, sql };
    });
    vi.spyOn(adapter, 'runOnOwnConnection').mockImplementation(async statements => {
      let rows: Record<string, unknown>[] = [];
      for (const statement of statements) rows = await run(statement);
      return rows;
    });
  });

  const save = () => adapter.createOrReplaceProcedure('shop', NEW);

  it('tries the new one under another name first, each time with the settings of the old one', async () => {
    await save();
    const temp = /`(p_drg_[0-9a-f]{8})`/.exec(sent.join('\n'))![1];
    const create = (name: string) =>
      `CREATE DEFINER = \`root\`@\`localhost\` PROCEDURE \`${name}\`() SELECT 2`;
    expect(sent).toEqual([
      SETTINGS[2],
      'SHOW CREATE PROCEDURE `shop`.`p`',
      ...SETTINGS,
      create(temp),
      `DROP PROCEDURE IF EXISTS \`shop\`.\`${temp}\``,
      'DROP PROCEDURE IF EXISTS `shop`.`p`',
      ...SETTINGS,
      create('p')
    ]);
    expect([...objects.keys()]).toEqual(['p']);
  });

  it('drops nothing when the new one is refused', async () => {
    refusal = sql => (/^CREATE.*SELECT 2/.test(sql) ? 'syntax error' : undefined);
    await expect(save()).rejects.toThrow('syntax error');
    expect([...objects]).toEqual([['p', OLD]]);
    expect(sent.some(sql => sql.startsWith('DROP'))).toBe(false);
  });

  it('drops nothing when the old definition may not be read', async () => {
    objects.set('p', '');
    await expect(save()).rejects.toThrow('may not read its definition');
    expect(objects.has('p')).toBe(true);
  });

  it('puts the old one back when only the last CREATE fails', async () => {
    refusal = sql => (/^CREATE.*`p`\(\) SELECT 2/.test(sql) ? 'gone away' : undefined);
    await expect(save()).rejects.toThrow('gone away');
    expect([...objects]).toEqual([['p', OLD]]);
    expect(sent.slice(-4)).toEqual([...SETTINGS, OLD]);
  });

  it('hands over the old definition when it cannot be put back', async () => {
    refusal = sql =>
      sql === OLD || /^CREATE.*`p`\(\) SELECT 2/.test(sql) ? 'connection lost' : undefined;
    await expect(save()).rejects.toThrow(/could not restore[\s\S]*PROCEDURE "p"/);
  });

  describe('under a new name', () => {
    const rename = (name: string) =>
      adapter.updateTrigger('shop', 'p', {
        name,
        table: 'users',
        event: 'DELETE',
        timing: 'AFTER',
        body: 'SET @a = 1',
        orderType: 'FOLLOWS',
        orderAnchor: 'other'
      });

    it('drops the old one once the new one is there', async () => {
      await rename('q');
      expect(sent).toEqual([
        ...SETTINGS,
        'CREATE DEFINER = `root`@`localhost` TRIGGER `shop`.`q` AFTER DELETE ON `shop`.`users` FOR EACH ROW FOLLOWS `other` SET @a = 1',
        'DROP TRIGGER IF EXISTS `shop`.`p`'
      ]);
    });

    it('leaves both alone when the name is taken', async () => {
      objects.set('q', 'CREATE TRIGGER q');
      await expect(rename('q')).rejects.toThrow('q already exists');
      expect([...objects.keys()]).toEqual(['p', 'q']);
    });

    it('does not leave two when the old one cannot go', async () => {
      refusal = sql => (/^DROP.*`p`/.test(sql) ? 'access denied' : undefined);
      await expect(rename('q')).rejects.toThrow('access denied');
      expect([...objects.keys()]).toEqual(['p']);
    });
  });

  it('tries an event as one that cannot fire', async () => {
    await adapter.createEvent('shop', {
      name: 'p',
      type: 'RECURRING',
      status: 'ENABLE',
      interval_value: '1',
      interval_field: 'SECOND',
      timezone: 'America/New_York',
      body: 'DELETE FROM sessions'
    });
    const created = sent.filter(sql => sql.startsWith('CREATE'));
    expect(created[0]).toMatch(/`p_drg_\w+` .* ON COMPLETION PRESERVE DISABLE DO DELETE/);
    expect(created[1]).toMatch(/`shop`\.`p` ON SCHEDULE EVERY 1 SECOND ENABLE DO DELETE/);
    expect(sent).toContain("SET @@session.time_zone = 'America/New_York'");
  });
});

describe('objectSettings', () => {
  it('gives way to the character set of the session when the old one would garble the text', () => {
    const latin = { characterSetClient: 'latin1', collationConnection: 'latin1_swedish_ci' };
    expect(objectSettings(latin, "SELECT 'cafe'")).toHaveLength(2);
    expect(objectSettings(latin, "SELECT 'café'")).toEqual([]);
    expect(objectSettings({ characterSetClient: 'utf8mb3' }, "SELECT '😀'")).toEqual([]);
  });

  it('sets an empty sql_mode, and escapes a value', () => {
    expect(objectSettings({ sqlMode: '', timeZone: "a'b" }, 'x')).toEqual([
      "SET @@session.time_zone = 'a''b'",
      "SET @@session.sql_mode = ''"
    ]);
  });
});
