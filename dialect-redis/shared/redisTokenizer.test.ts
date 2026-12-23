import { describe, it, expect } from 'vitest';
import {
  getRedisBlockAtLine,
  parseRedisConsoleBlocks,
  tokenizeRedisDocument
} from './redisTokenizer';

const NL = String.fromCharCode(10);
const BS = String.fromCharCode(92);

describe('redisTokenizer', () => {
  it('splits commands on newlines outside quotes and skips blanks and # comments', () => {
    const doc = [
      '# header comment',
      '',
      '  # indented comment',
      'SET greeting hello',
      '',
      'GET greeting',
      'SET tag #not-a-comment'
    ].join(NL);

    const cmds = tokenizeRedisDocument(doc);
    expect(cmds.map(c => c.args)).toEqual([
      ['SET', 'greeting', 'hello'],
      ['GET', 'greeting'],
      ['SET', 'tag', '#not-a-comment']
    ]);
    expect(cmds[0]).toMatchObject({ startLine: 4, endLine: 4 });
    expect(cmds[1]).toMatchObject({ startLine: 6, endLine: 6 });
    expect(cmds[2]).toMatchObject({ startLine: 7, endLine: 7 });
  });

  it('keeps quoted multi-line JSON arguments in a single command and never splits on semicolons', () => {
    const doc = [
      'SET user:1 "{',
      '  ' + BS + '"name' + BS + '": ' + BS + '"Ada;Lovelace' + BS + '",',
      '  ' + BS + '"role' + BS + '": ' + BS + '"admin' + BS + '"',
      '}"',
      'SET semi a;b;c'
    ].join(NL);

    const cmds = tokenizeRedisDocument(doc);
    expect(cmds).toHaveLength(2);
    expect(cmds[0].args[0]).toBe('SET');
    expect(cmds[0].args[1]).toBe('user:1');
    expect(JSON.parse(cmds[0].args[2])).toEqual({ name: 'Ada;Lovelace', role: 'admin' });
    expect(cmds[0]).toMatchObject({ startLine: 1, endLine: 4 });
    expect(cmds[1].args).toEqual(['SET', 'semi', 'a;b;c']);
    expect(cmds[1]).toMatchObject({ startLine: 5, endLine: 5 });
  });

  it('decodes double-quoted redis-cli escapes including exact binary hex bytes', () => {
    const cmd =
      'SET bin "a' + BS + 'nb' + BS + 'tc' + BS + '"' + BS + BS + BS + 'xff' + BS + 'x00"';
    const [parsed] = tokenizeRedisDocument(cmd);
    expect(parsed.args.slice(0, 2)).toEqual(['SET', 'bin']);
    expect(Array.from(parsed.argBytes[2])).toEqual([
      0x61, 0x0a, 0x62, 0x09, 0x63, 0x22, 0x5c, 0xff, 0x00
    ]);
  });

  it('treats single-quoted strings literally except escaped single quotes', () => {
    const doc = "SET raw 'line1" + BS + 'nline2' + BS + 'tit' + BS + "'s'";
    const [parsed] = tokenizeRedisDocument(doc);
    expect(parsed.args).toEqual(['SET', 'raw', 'line1' + BS + 'nline2' + BS + "tit's"]);
  });

  it('flags unterminated quotes without throwing', () => {
    const [unclosedDouble] = tokenizeRedisDocument('SET k "unterminated');
    expect(unclosedDouble.unterminatedQuote).toBe('"');

    const [unclosedSingle] = tokenizeRedisDocument("SET k 'unterminated");
    expect(unclosedSingle.unterminatedQuote).toBe("'");
  });

  it('groups MULTI ... EXEC and MULTI ... DISCARD into one console block', () => {
    const doc = [
      'PING',
      'MULTI',
      'SET a 1',
      'INCR a',
      'EXEC',
      'MULTI',
      'SET b 2',
      'DISCARD',
      'GET a'
    ].join(NL);

    const blocks = parseRedisConsoleBlocks(doc);
    expect(blocks).toHaveLength(4);
    expect(blocks[0]).toEqual({ raw: 'PING', startLine: 1, endLine: 1 });
    expect(blocks[1]).toEqual({
      raw: ['MULTI', 'SET a 1', 'INCR a', 'EXEC'].join(NL),
      startLine: 2,
      endLine: 5
    });
    expect(blocks[2]).toEqual({
      raw: ['MULTI', 'SET b 2', 'DISCARD'].join(NL),
      startLine: 6,
      endLine: 8
    });
    expect(blocks[3]).toEqual({ raw: 'GET a', startLine: 9, endLine: 9 });
  });

  it('resolves the whole logical command or MULTI block at the cursor line', () => {
    const doc = [
      '# top comment',
      'SET doc "{',
      '  ' + BS + '"k' + BS + '": 1',
      '}"',
      '',
      'MULTI',
      'INCR c',
      'EXEC'
    ].join(NL);

    expect(getRedisBlockAtLine(doc, 3)).toMatchObject({ startLine: 2, endLine: 4 });
    expect(getRedisBlockAtLine(doc, 7)).toMatchObject({ startLine: 6, endLine: 8 });
    // Blank line between blocks falls back to preceding block.
    expect(getRedisBlockAtLine(doc, 5)).toMatchObject({ startLine: 2, endLine: 4 });
    // Comment above first block picks first block.
    expect(getRedisBlockAtLine(doc, 1)).toMatchObject({ startLine: 2, endLine: 4 });
  });
});
