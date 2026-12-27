import { describe, it, expect } from 'vitest';
import { parseCommandInfoReply } from './redisCommandCatalog';
import {
  assessRedisRisk,
  checkRedisReadOnlyQuery,
  classifyRedisCommand,
  getConsoleDisallowedReason,
  hasNoWritesShebang,
  isRedisCommandReadOnly,
  requiresRedisConfirmation
} from './redisCommandClassifier';

const NL = String.fromCharCode(10);

/**
 * Recorded `COMMAND INFO` structure from Redis 8 (10-element tuples with nested subcommands).
 */
const REDIS_8_COMMAND_INFO_FIXTURE = parseCommandInfoReply([
  ['get', 2, ['readonly', 'fast'], 1, 1, 1, ['@read', '@string', '@fast'], [], [], []],
  ['set', -3, ['write', 'denyoom'], 1, 1, 1, ['@write', '@string', '@slow'], [], [], []],
  ['info', -1, ['loading', 'stale'], 0, 0, 0, ['@slow', '@dangerous'], [], [], []],
  ['ping', -1, ['fast', 'stale'], 0, 0, 0, ['@fast', '@connection'], [], [], []],
  ['eval', -3, ['noscript', 'movablekeys'], 0, 0, 0, ['@slow', '@scripting'], [], [], []],
  [
    'eval_ro',
    -3,
    ['readonly', 'noscript', 'movablekeys'],
    0,
    0,
    0,
    ['@read', '@slow', '@scripting'],
    [],
    [],
    []
  ],
  ['fcall', -3, ['noscript', 'movablekeys'], 0, 0, 0, ['@slow', '@scripting'], [], [], []],
  [
    'fcall_ro',
    -3,
    ['readonly', 'noscript', 'movablekeys'],
    0,
    0,
    0,
    ['@read', '@slow', '@scripting'],
    [],
    [],
    []
  ],
  ['flushdb', -1, ['write'], 0, 0, 0, ['@keyspace', '@write', '@slow', '@dangerous'], [], [], []],
  [
    'keys',
    2,
    ['readonly', 'sort_for_script'],
    0,
    0,
    0,
    ['@keyspace', '@read', '@slow', '@dangerous'],
    [],
    [],
    []
  ],
  [
    'config',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      [
        'config|get',
        -2,
        ['admin', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        []
      ],
      [
        'config|set',
        -3,
        ['admin', 'noscript', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        []
      ]
    ]
  ],
  [
    'client',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      [
        'client|list',
        -2,
        ['admin', 'noscript', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous', '@connection'],
        [],
        [],
        []
      ],
      [
        'client|kill',
        -3,
        ['admin', 'noscript', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous', '@connection'],
        [],
        [],
        []
      ],
      [
        'client|reply',
        3,
        ['noscript', 'loading', 'stale', 'fast'],
        0,
        0,
        0,
        ['@fast', '@connection'],
        [],
        [],
        []
      ]
    ]
  ],
  [
    'acl',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      ['acl|whoami', 2, ['loading', 'stale', 'fast'], 0, 0, 0, ['@fast'], [], [], []],
      [
        'acl|setuser',
        -3,
        ['admin', 'noscript', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        []
      ],
      [
        'acl|deluser',
        -3,
        ['admin', 'noscript', 'loading', 'stale'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        []
      ]
    ]
  ],
  ['custom.read', 2, ['readonly', 'fast'], 1, 1, 1, ['@read'], [], [], []],
  ['custom.write', 3, ['write'], 1, 1, 1, ['@write'], [], [], []]
]);

/**
 * Recorded `COMMAND INFO` structure from Valkey 8 (including Valkey module/container shapes).
 */
const VALKEY_8_COMMAND_INFO_FIXTURE = parseCommandInfoReply([
  ['get', 2, ['readonly', 'fast'], 1, 1, 1, ['@read', '@string', '@fast'], [], [], []],
  ['hgetall', 2, ['readonly', 'random'], 1, 1, 1, ['@read', '@hash', '@slow'], [], [], []],
  ['hset', -4, ['write', 'denyoom', 'fast'], 1, 1, 1, ['@write', '@hash', '@fast'], [], [], []],
  [
    'cluster',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      ['cluster|info', 2, ['loading', 'stale', 'fast'], 0, 0, 0, ['@fast'], [], [], []],
      ['cluster|shards', 2, ['loading', 'stale'], 0, 0, 0, ['@slow'], [], [], []],
      [
        'cluster|reset',
        -2,
        ['admin', 'noscript'],
        0,
        0,
        0,
        ['@admin', '@slow', '@dangerous'],
        [],
        [],
        []
      ]
    ]
  ],
  [
    'function',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      [
        'function|list',
        -2,
        ['readonly', 'noscript'],
        0,
        0,
        0,
        ['@read', '@slow', '@scripting'],
        [],
        [],
        []
      ],
      [
        'function|flush',
        -2,
        ['write', 'noscript'],
        0,
        0,
        0,
        ['@write', '@slow', '@scripting'],
        [],
        [],
        []
      ]
    ]
  ],
  [
    'script',
    -2,
    [],
    0,
    0,
    0,
    [],
    [],
    [],
    [
      ['script|exists', -3, ['noscript', 'fast'], 0, 0, 0, ['@fast', '@scripting'], [], [], []],
      ['script|flush', -2, ['noscript'], 0, 0, 0, ['@slow', '@scripting'], [], [], []]
    ]
  ]
]);

describe('redisCommandClassifier', () => {
  it('classifies commands and container subcommands accurately against Redis 8 COMMAND INFO', () => {
    expect(isRedisCommandReadOnly(['GET', 'k'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);
    expect(isRedisCommandReadOnly(['INFO', 'server'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);
    expect(isRedisCommandReadOnly(['PING'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);
    expect(
      isRedisCommandReadOnly(['CONFIG', 'GET', 'databases'], REDIS_8_COMMAND_INFO_FIXTURE)
    ).toBe(true);
    expect(isRedisCommandReadOnly(['CLIENT', 'LIST'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);
    expect(isRedisCommandReadOnly(['ACL', 'WHOAMI'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);
    expect(isRedisCommandReadOnly(['EVAL_RO', 'return 1', '0'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      true
    );
    expect(isRedisCommandReadOnly(['FCALL_RO', 'myfn', '0'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      true
    );
    expect(isRedisCommandReadOnly(['CUSTOM.READ', 'k'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(true);

    expect(isRedisCommandReadOnly(['SET', 'k', 'v'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(false);
    expect(
      isRedisCommandReadOnly(['CONFIG', 'SET', 'save', ''], REDIS_8_COMMAND_INFO_FIXTURE)
    ).toBe(false);
    expect(
      isRedisCommandReadOnly(['CLIENT', 'KILL', 'ID', '1'], REDIS_8_COMMAND_INFO_FIXTURE)
    ).toBe(false);
    expect(isRedisCommandReadOnly(['ACL', 'SETUSER', 'bob'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(isRedisCommandReadOnly(['ACL', 'LOG', 'RESET'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(isRedisCommandReadOnly(['EVAL', 'return 1', '0'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(isRedisCommandReadOnly(['FCALL', 'myfn', '0'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(isRedisCommandReadOnly(['CUSTOM.WRITE', 'k', 'v'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(isRedisCommandReadOnly(['UNKNOWN.MODCMD', 'k'], REDIS_8_COMMAND_INFO_FIXTURE)).toBe(
      false
    );
    expect(
      isRedisCommandReadOnly(['SORT', 'mylist', 'STORE', 'out'], REDIS_8_COMMAND_INFO_FIXTURE)
    ).toBe(false);
  });

  it('classifies container subcommands accurately against Valkey 8 COMMAND INFO', () => {
    expect(classifyRedisCommand(['CLUSTER', 'INFO'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe('read');
    expect(classifyRedisCommand(['CLUSTER', 'SHARDS'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe('read');
    expect(classifyRedisCommand(['CLUSTER', 'RESET', 'SOFT'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe(
      'destructive'
    );
    expect(classifyRedisCommand(['FUNCTION', 'LIST'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe('read');
    expect(classifyRedisCommand(['FUNCTION', 'FLUSH'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe(
      'destructive'
    );
    expect(classifyRedisCommand(['SCRIPT', 'EXISTS', 'abc'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe(
      'read'
    );
    expect(classifyRedisCommand(['SCRIPT', 'FLUSH'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe(
      'destructive'
    );
    expect(classifyRedisCommand(['HGETALL', 'h'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe('read');
    expect(classifyRedisCommand(['HSET', 'h', 'f', 'v'], VALKEY_8_COMMAND_INFO_FIXTURE)).toBe(
      'write'
    );
  });

  it('requires confirmation for the curated D5 list and exempts EVAL with #!lua flags=no-writes', () => {
    const confirmCases: string[][] = [
      ['FLUSHALL'],
      ['FLUSHDB'],
      ['CONFIG', 'SET', 'maxmemory', '0'],
      ['SHUTDOWN'],
      ['DEBUG', 'SLEEP', '1'],
      ['CLIENT', 'KILL', 'ID', '42'],
      ['KEYS', '*'],
      ['MODULE', 'LOAD', '/tmp/mod.so'],
      ['REPLICAOF', 'NO', 'ONE'],
      ['SLAVEOF', 'NO', 'ONE'],
      ['FAILOVER'],
      ['CLUSTER', 'RESET'],
      ['SCRIPT', 'FLUSH'],
      ['FUNCTION', 'FLUSH'],
      ['ACL', 'SETUSER', 'bob', 'on'],
      ['ACL', 'DELUSER', 'bob'],
      ['EVAL', 'return redis.call("SET", "a", "1")', '0'],
      ['EVALSHA', 'deadbeef', '0'],
      ['FCALL', 'my_fn', '0']
    ];
    for (const args of confirmCases) {
      expect(requiresRedisConfirmation(args), args.join(' ')).toBe(true);
    }

    const noWritesScript =
      '#!lua flags=no-writes,allow-oom' + NL + 'return redis.call("GET", KEYS[1])';
    expect(hasNoWritesShebang(noWritesScript)).toBe(true);
    expect(requiresRedisConfirmation(['EVAL', noWritesScript, '1', 'k'])).toBe(false);
    expect(requiresRedisConfirmation(['EVAL_RO', 'return 1', '0'])).toBe(false);
    expect(requiresRedisConfirmation(['FCALL_RO', 'fn', '0'])).toBe(false);
    expect(requiresRedisConfirmation(['SET', 'k', 'v'])).toBe(false);
    expect(requiresRedisConfirmation(['GET', 'k'])).toBe(false);
  });

  it('refuses protocol-corrupting and Pub/Sub commands in the console', () => {
    for (const args of [
      ['HELLO', '3'],
      ['CLIENT', 'REPLY', 'OFF'],
      ['RESET'],
      ['QUIT'],
      ['MONITOR'],
      ['AUTH', 'secret']
    ]) {
      expect(getConsoleDisallowedReason(args), args.join(' ')).toBeTruthy();
    }

    for (const args of [
      ['SUBSCRIBE', 'news'],
      ['PSUBSCRIBE', 'news.*'],
      ['SSUBSCRIBE', 'shard']
    ]) {
      expect(getConsoleDisallowedReason(args)).toMatch(/Pub\/Sub tab/i);
    }

    expect(getConsoleDisallowedReason(['GET', 'k'])).toBeNull();
    expect(getConsoleDisallowedReason(['CLIENT', 'LIST'])).toBeNull();
  });

  it('checks multi-command and MULTI/EXEC blocks for risk and read-only enforcement', () => {
    expect(assessRedisRisk('MULTI' + NL + 'GET a' + NL + 'FLUSHDB' + NL + 'EXEC')).toEqual({
      risk: 'destructive',
      command: 'FLUSHDB'
    });
    expect(assessRedisRisk('KEYS *' + NL + 'FLUSHDB')).toEqual({
      risk: 'destructive',
      command: 'FLUSHDB'
    });
    expect(assessRedisRisk('KEYS *' + NL + 'SET a 1').risk).toBe('destructive');
    expect(checkRedisReadOnlyQuery('MULTI' + NL + 'GET a' + NL + 'DBSIZE' + NL + 'EXEC')).toEqual({
      allowed: true
    });
    expect(
      checkRedisReadOnlyQuery('MULTI' + NL + 'GET a' + NL + 'SET b 1' + NL + 'EXEC').allowed
    ).toBe(false);
  });
});
