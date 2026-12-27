import { describe, expect, it } from 'vitest';
import { expiryText, parseExpiry } from './redisExpiry';

describe('expiry text', () => {
  it('shows a time to live in units, and nothing for none', () => {
    expect(expiryText('-1')).toBe('');
    expect(expiryText('1800000')).toBe('30m');
    expect(expiryText('129600000')).toBe('1d 12h');
    expect(expiryText('86461000')).toBe('1d 1m 1s');
    expect(expiryText('200')).toBe('1s');
  });

  it.each([
    ['', null],
    ['  ', null],
    ['90', '90000'],
    ['30m', '1800000'],
    ['1d 12h', '129600000'],
    ['1D12H', '129600000'],
    ['2 h', '7200000'],
    ['0', undefined],
    ['soon', undefined],
    ['1h later', undefined],
    ['99999999d', undefined]
  ])('reads %j', (typed, ms) => {
    expect(parseExpiry(typed)).toBe(ms);
  });
});
