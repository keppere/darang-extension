const ROUND2_CONSTANT = 0x5a827999;
const ROUND3_CONSTANT = 0x6ed9eba1;
const UINT64_MASK = 0xffffffffffffffffn;

const ROUND1_ORDER = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15] as const;
const ROUND2_ORDER = [0, 4, 8, 12, 1, 5, 9, 13, 2, 6, 10, 14, 3, 7, 11, 15] as const;
const ROUND3_ORDER = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15] as const;

function rotl32(value: number, shift: number): number {
  return (value << shift) | (value >>> (32 - shift));
}

function f(x: number, y: number, z: number): number {
  return (x & y) | (~x & z);
}

function g(x: number, y: number, z: number): number {
  return (x & y) | (x & z) | (y & z);
}

function h(x: number, y: number, z: number): number {
  return x ^ y ^ z;
}

/**
 * Computes the 16-byte RFC 1320 MD4 digest of `bytes`.
 * OpenSSL 3 disables MD4 by default, so NTLM computes the NT password hash in JS.
 */
export function md4(bytes: Uint8Array): Buffer {
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = Buffer.alloc(paddedLength);
  padded.set(bytes, 0);
  padded[bytes.length] = 0x80;
  padded.writeBigUInt64LE((BigInt(bytes.length) * 8n) & UINT64_MASK, paddedLength - 8);

  let a = 0x67452301;
  let b = 0xefcdab89 | 0;
  let c = 0x98badcfe | 0;
  let d = 0x10325476;

  const words = new Int32Array(16);

  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let j = 0; j < 16; j += 1) {
      words[j] = padded.readInt32LE(offset + j * 4);
    }

    const aa = a;
    const bb = b;
    const cc = c;
    const dd = d;

    for (let i = 0; i < 16; i += 4) {
      a = rotl32((a + f(b, c, d) + words[ROUND1_ORDER[i]]) | 0, 3);
      d = rotl32((d + f(a, b, c) + words[ROUND1_ORDER[i + 1]]) | 0, 7);
      c = rotl32((c + f(d, a, b) + words[ROUND1_ORDER[i + 2]]) | 0, 11);
      b = rotl32((b + f(c, d, a) + words[ROUND1_ORDER[i + 3]]) | 0, 19);
    }

    for (let i = 0; i < 16; i += 4) {
      a = rotl32((a + g(b, c, d) + words[ROUND2_ORDER[i]] + ROUND2_CONSTANT) | 0, 3);
      d = rotl32((d + g(a, b, c) + words[ROUND2_ORDER[i + 1]] + ROUND2_CONSTANT) | 0, 5);
      c = rotl32((c + g(d, a, b) + words[ROUND2_ORDER[i + 2]] + ROUND2_CONSTANT) | 0, 9);
      b = rotl32((b + g(c, d, a) + words[ROUND2_ORDER[i + 3]] + ROUND2_CONSTANT) | 0, 13);
    }

    for (let i = 0; i < 16; i += 4) {
      a = rotl32((a + h(b, c, d) + words[ROUND3_ORDER[i]] + ROUND3_CONSTANT) | 0, 3);
      d = rotl32((d + h(a, b, c) + words[ROUND3_ORDER[i + 1]] + ROUND3_CONSTANT) | 0, 9);
      c = rotl32((c + h(d, a, b) + words[ROUND3_ORDER[i + 2]] + ROUND3_CONSTANT) | 0, 11);
      b = rotl32((b + h(c, d, a) + words[ROUND3_ORDER[i + 3]] + ROUND3_CONSTANT) | 0, 15);
    }

    a = (a + aa) | 0;
    b = (b + bb) | 0;
    c = (c + cc) | 0;
    d = (d + dd) | 0;
  }

  const digest = Buffer.alloc(16);
  digest.writeUInt32LE(a >>> 0, 0);
  digest.writeUInt32LE(b >>> 0, 4);
  digest.writeUInt32LE(c >>> 0, 8);
  digest.writeUInt32LE(d >>> 0, 12);
  return digest;
}
