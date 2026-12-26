import { describe, expect, it } from 'vitest';
import { md4 } from './md4';

describe('md4', () => {
  it('matches every RFC 1320 appendix A.5 test vector', () => {
    const vectors: readonly (readonly [string, string])[] = [
      ['', '31d6cfe0d16ae931b73c59d7e0c089c0'],
      ['a', 'bde52cb31de33e46245e05fbdbd6fb24'],
      ['abc', 'a448017aaf21d8525fc10ae87aa6729d'],
      ['message digest', 'd9130a8164549fe818874806e1c7014b'],
      ['abcdefghijklmnopqrstuvwxyz', 'd79e1c308aa5bbcdeea8ed63df412da9'],
      [
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
        '043f8582f241db351ce627e153e7f0e4'
      ],
      [
        '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
        'e33b4ddc9c38f2199c3e7b164fcc0536'
      ]
    ];

    for (const [input, expectedHex] of vectors) {
      const digest = md4(Buffer.from(input, 'ascii'));
      expect(digest).toHaveLength(16);
      expect(digest.toString('hex')).toBe(expectedHex);
    }
  });

  it('produces distinct 16-byte digests across the 55/56/63/64/65-byte block boundaries', () => {
    const lengths = [55, 56, 63, 64, 65];
    const digests = lengths.map(len => md4(new Uint8Array(len).fill(0x61)));

    for (const digest of digests) {
      expect(digest).toHaveLength(16);
    }
    const uniqueHex = new Set(digests.map(d => d.toString('hex')));
    expect(uniqueHex.size).toBe(lengths.length);
  });
});
