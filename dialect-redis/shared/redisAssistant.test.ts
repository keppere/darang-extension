import { describe, expect, it } from 'vitest';
import type { QueryResult } from '@shared/types/query.types';
import { redisSampleQuery, redisSampleRecords } from './redisAssistant';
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

  it('reads the key names out of a mapped SCAN reply', () => {
    const map = (keys: string[]) =>
      mapRedisReply(['17', keys], ['SCAN', '0'], {
        respVersion: 3,
        sql: '',
        executionTimeMs: 1
      }) as QueryResult;
    expect(redisSampleRecords(map(['a', 'b:"1"']))).toEqual([{ key: 'a' }, { key: 'b:"1"' }]);
    expect(redisSampleRecords(map([]))).toEqual([]);
  });
});
