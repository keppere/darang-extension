import { describe, expect, it } from 'vitest';
import { escapeRedisBytes, fromBase64Key, replyText, toRedisBytes } from './redisBytes';

describe('toRedisBytes', () => {
  it('keeps UTF-8 text as its display and the exact bytes as base64', () => {
    const key = Buffer.from('user:ñandú:1', 'utf8');
    const shown = toRedisBytes(key);
    expect(shown).toEqual({ bytes: key.toString('base64'), display: 'user:ñandú:1', isUtf8: true });
    expect(fromBase64Key(shown.bytes).equals(key)).toBe(true);
  });

  it('escapes invalid UTF-8 redis-cli style and round-trips the bytes', () => {
    const key = Buffer.from([0x6b, 0x3a, 0xff, 0x00, 0x5c, 0x22]);
    const shown = toRedisBytes(key);
    expect(shown.isUtf8).toBe(false);
    expect(shown.display).toBe('k:\\xff\\x00\\\\\\"');
    expect(fromBase64Key(shown.bytes).equals(key)).toBe(true);
  });

  it('shows a value cut inside a multi-byte character as text when only its cut tail is broken', () => {
    const cut = Buffer.from('añ', 'utf8').subarray(0, 2); // 'a' + the first byte of 'ñ'
    expect(toRedisBytes(cut).isUtf8).toBe(false);
    expect(toRedisBytes(cut, { truncated: true })).toMatchObject({ display: 'a', isUtf8: true });
    expect(fromBase64Key(toRedisBytes(cut, { truncated: true }).bytes).equals(cut)).toBe(true);
  });

  it.each([
    ['a byte that starts no sequence', [0x61, 0xff]],
    ['an overlong lead (0xc0)', [0x61, 0xc0]],
    ['a lead past U+10FFFF (0xf5)', [0x61, 0xf5]]
  ])('does not cut %s off a value: it stays binary', (_what, bytes) => {
    expect(toRedisBytes(Buffer.from(bytes), { truncated: true }).isUtf8).toBe(false);
  });

  it('cuts an incomplete 4-byte sequence (U+1F600 cut after 3 bytes)', () => {
    const cut = Buffer.from('a😀', 'utf8').subarray(0, 4);
    expect(toRedisBytes(cut, { truncated: true })).toMatchObject({ display: 'a', isUtf8: true });
  });

  it('still calls a cut value binary when its body is not UTF-8', () => {
    expect(toRedisBytes(Buffer.from([0xff, 0x61]), { truncated: true }).isUtf8).toBe(false);
  });
});

describe('replyText', () => {
  it('keeps integers above 2^53 exact', () => {
    expect(replyText('9007199254740993')).toBe('9007199254740993');
    expect(replyText(Buffer.from('18446744073709551615'))).toBe('18446744073709551615');
  });
});

describe('escapeRedisBytes', () => {
  it('leaves printable ASCII alone', () => {
    expect(escapeRedisBytes(Buffer.from('a b~'))).toBe('a b~');
  });
});
