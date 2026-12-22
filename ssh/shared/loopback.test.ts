import { describe, it, expect } from 'vitest';
import { bindAddressMatches, isLoopbackAddress } from './loopback';

describe('isLoopbackAddress', () => {
  it.each([
    '127.0.0.1',
    '127.1.2.3',
    '::1',
    '0:0:0:0:0:0:0:1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1',
    '::127.0.0.1'
  ])('%s is loopback', ip => expect(isLoopbackAddress(ip)).toBe(true));

  it.each([
    '10.0.0.1',
    '0.127.0.1',
    '::ffff:7f',
    '::ffff:0:7f01',
    '::ffff:10.0.0.1',
    '',
    undefined
  ])('%s is not loopback', ip => expect(isLoopbackAddress(ip)).toBe(false));
});

describe('bindAddressMatches', () => {
  it('treats loopback spellings as one address in both directions', () => {
    for (const a of ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']) {
      for (const b of ['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']) {
        expect(bindAddressMatches(a, b)).toBe(true);
      }
    }
  });

  it('keeps other addresses distinct', () => {
    expect(bindAddressMatches('10.0.0.5', '10.0.0.5')).toBe(true);
    expect(bindAddressMatches('10.0.0.5', '10.0.0.6')).toBe(false);
    expect(bindAddressMatches('10.0.0.5', '127.0.0.1')).toBe(false);
    expect(bindAddressMatches('::ffff:10.0.0.5', '10.0.0.5')).toBe(true);
  });
});
