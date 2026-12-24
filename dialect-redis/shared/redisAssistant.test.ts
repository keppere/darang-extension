import { describe, expect, it } from 'vitest';
import type { QueryResult } from '@shared/types/query.types';
import { redisReadResults, redisSampleQuery, refuseRedisRead } from './redisAssistant';
import { checkRedisReadOnlyQuery } from './redisCommandClassifier';
import { mapRedisReply } from './redisReplyMapper';
import { tokenizeRedisDocument } from './redisTokenizer';

describe('the assistant’s sample query', () => {
  it.each([
    'user:*',
    'with space',
    'quote " COUNT 1',
    'back\\slash\\',
    'line\nGET secret',
    'cr\r\nDEL user:1',
    "single ' quote",
    'é-ключ-🔑',
    '\u0000\u007f',
    ''
  ])('is one read of exactly the name it was given: %j', name => {
    const query = redisSampleQuery(name);
    const commands = tokenizeRedisDocument(query);
    expect(commands.map(c => c.args)).toEqual([['SCAN', '0', 'MATCH', name, 'COUNT', '1000']]);
    expect(commands[0].unterminatedQuote).toBeFalsy();
    expect(checkRedisReadOnlyQuery(query).allowed).toBe(true);
  });
});

describe('reads the assistant may not run although the guard allows them', () => {
  it.each([
    'WAIT 1 0',
    'WAITAOF 1 0 0',
    'XREAD BLOCK 0 STREAMS s $',
    'xread count 5 block 0 streams s $',
    'EVAL_RO "while true do end" 0',
    'EVALSHA_RO abc 0',
    'FCALL_RO f 0',
    'KEYS *',
    'MULTI',
    'WATCH a',
    'SUBSCRIBE news',
    'GET a\nWAIT 1 0'
  ])('%j', query => {
    expect(checkRedisReadOnlyQuery(query).allowed).toBe(true);
    expect(refuseRedisRead(query)).toMatch(/\w/);
  });

  it.each([
    'GET a',
    'SCAN 0',
    'XREAD COUNT 5 STREAMS s 0',
    'XREAD STREAMS block 0',
    'CONFIG GET maxmemory',
    'GET wait'
  ])('leaves %j alone', query => {
    expect(refuseRedisRead(query)).toBeUndefined();
  });
});

describe('replies as the model may see them', () => {
  const HASH = 'a'.repeat(64);
  const read = (query: string, reply: unknown, respVersion: 2 | 3 = 3): QueryResult => {
    const [{ args }] = tokenizeRedisDocument(query);
    const mapped = mapRedisReply(reply, args, { respVersion, sql: '', executionTimeMs: 1 });
    return redisReadResults(query, [mapped])[0];
  };

  it.each([2, 3] as const)('masks the passwords of CONFIG GET (RESP%i)', respVersion => {
    const config = {
      maxmemory: '100mb',
      requirepass: 'hunter2',
      masterauth: 'hunter3',
      'tls-key-file-pass': 'hunter4',
      'ldap.search_bind_passwd': 'hunter5',
      primaryauth: ''
    };
    const reply = respVersion === 3 ? config : Object.entries(config).flat();
    for (const query of ['CONFIG GET *', 'config get requirepass']) {
      const { rows } = read(query, reply, respVersion);
      expect(JSON.stringify(rows)).not.toContain('hunter');
      expect(rows[0]).toEqual({ field: 'maxmemory', value: '100mb' });
      expect(rows[1]).toEqual({ field: 'requirepass', value: '[REDACTED]' });
      expect(rows[5]).toEqual({ field: 'primaryauth', value: '' });
    }
  });

  it('masks every value of a CONFIG GET reply whose shape it does not know', () => {
    const { rows } = read('CONFIG GET *', ['requirepass', 'hunter2', 'odd']);
    expect(JSON.stringify(rows)).not.toContain('hunter2');
  });

  it('masks password hashes of ACL users, and passwords older servers put in the slow log', () => {
    const list = read('ACL LIST', [`user ada on #${HASH} ~* +@all`]);
    expect(list.rows[0].value).toBe('user ada on #[REDACTED] ~* +@all');
    const user = read('ACL GETUSER ada', { flags: ['on'], passwords: [HASH] });
    expect(JSON.stringify(user.rows)).not.toContain(HASH);
    const slow = read('SLOWLOG GET', [
      [1, 2, 3, ['CONFIG', 'SET', 'requirepass', 'hunter2'], '::1', ''],
      [2, 2, 3, ['GET', 'a'], '::1', '']
    ]);
    expect(JSON.stringify(slow.rows)).not.toContain('hunter2');
    expect(slow.rows[1].value).toContain('"GET","a"');
  });

  it('gives a scan page one row per record, and its cursor as a note', () => {
    const keys = read('SCAN 0', ['17', ['a', 'b:"1"']]);
    expect(keys.rows).toEqual([{ key: 'a' }, { key: 'b:"1"' }]);
    expect(keys.fields.map(f => f.name)).toEqual(['key']);
    expect(keys.messages).toEqual(['The server has more: the next cursor is 17.']);
    const none = read('SCAN 0', ['0', []]);
    expect(none.rows).toEqual([]);
    expect(none.messages).toEqual(['The server has no further page (cursor 0).']);
    expect(read('HSCAN h 0', ['0', ['f', 'v']]).rows).toEqual([{ field: 'f', value: 'v' }]);
    expect(read('HSCAN h 0 NOVALUES', ['0', ['f', 'g']]).rows).toEqual([
      { field: 'f' },
      { field: 'g' }
    ]);
    expect(read('SSCAN s 0', ['0', ['m']]).rows).toEqual([{ member: 'm' }]);
    expect(read('ZSCAN z 0', ['0', ['m', '1.5']]).rows).toEqual([{ member: 'm', score: '1.5' }]);
  });

  it('gives stream entries one row each, keeping a field named like a column', () => {
    const entries = [
      ['1-0', ['name', 'Ada', 'id', '7']],
      ['2-0', ['name', 'Bob']]
    ];
    const rows = [
      { id: '1-0', name: 'Ada', id_: '7' },
      { id: '2-0', name: 'Bob' }
    ];
    expect(read('XRANGE s - +', entries).rows).toEqual(rows);
    expect(read('XREVRANGE s + -', entries).rows).toEqual(rows);
    const read3 = read('XREAD STREAMS s 0', new Map([['s', entries]]));
    const read2 = read('XREAD STREAMS s 0', [['s', entries]], 2);
    expect(read3.rows).toEqual(rows.map(row => ({ stream: 's', ...row })));
    expect(read2.rows).toEqual(read3.rows);
  });

  it('leaves a reply of an unknown shape and other commands as they are', () => {
    expect(read('SCAN 0', 'odd').rows).toEqual([{ value: 'odd' }]);
    expect(read('XREAD STREAMS s $', null).rows).toEqual([{ value: '(nil)' }]);
    expect(read('LRANGE l 0 -1', ['["x",["y","z"]]']).rows[0].value).toBe('["x",["y","z"]]');
  });

  it('pairs each command with its reply, and shows nothing when they do not match', () => {
    const plain = (value: string): QueryResult => ({
      rows: [{ value }],
      fields: [],
      rowCount: 1,
      executionTimeMs: 1,
      sql: ''
    });
    const config = { ...plain(''), rows: [{ field: 'requirepass', value: 'hunter2' }] };
    const out = redisReadResults('# note\nGET a\nCONFIG GET requirepass', [plain('x'), config]);
    expect(out[0].rows).toEqual([{ value: 'x' }]);
    expect(out[1].rows).toEqual([{ field: 'requirepass', value: '[REDACTED]' }]);
    expect(() => redisReadResults('GET a', [plain('x'), config])).toThrow(/do not match/);
  });
});
