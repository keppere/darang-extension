import { describe, expect, it } from 'vitest';
import { ntlmAuthenticate, ntlmNegotiate, ntowfv2, readNtlmChallenge } from './ntlm';

const FLAG_UNICODE = 0x00000001;
const FLAG_OEM = 0x00000002;
const FLAG_REQUEST_TARGET = 0x00000004;
const FLAG_SIGN = 0x00000010;
const FLAG_SEAL = 0x00000020;
const FLAG_DATAGRAM = 0x00000040;
const FLAG_LM_KEY = 0x00000080;
const FLAG_NTLM = 0x00000200;
const FLAG_OEM_DOMAIN_SUPPLIED = 0x00001000;
const FLAG_OEM_WORKSTATION_SUPPLIED = 0x00002000;
const FLAG_ALWAYS_SIGN = 0x00008000;
const FLAG_EXTENDED_SESSIONSECURITY = 0x00080000;
const FLAG_TARGET_INFO = 0x00800000;
const FLAG_VERSION = 0x02000000;
const FLAG_128 = 0x20000000;
const FLAG_KEY_EXCH = 0x40000000;
const FLAG_56 = 0x80000000;

const MS_NLMP_4_2_4_TARGET_INFO = Buffer.from(
  '02000c0044006f006d00610069006e00' + '01000c00530065007200760065007200' + '00000000',
  'hex'
);

function buildAvPair(avId: number, value: Buffer): Buffer {
  const pair = Buffer.alloc(4 + value.length);
  pair.writeUInt16LE(avId, 0);
  pair.writeUInt16LE(value.length, 2);
  value.copy(pair, 4);
  return pair;
}

function buildChallengeBytes(options: {
  flags?: number;
  serverChallenge?: Buffer;
  targetName?: string;
  targetInfo?: Buffer;
  includeVersion?: boolean;
}): Buffer {
  const baseFlags =
    options.flags ??
    FLAG_UNICODE |
      FLAG_REQUEST_TARGET |
      FLAG_NTLM |
      FLAG_EXTENDED_SESSIONSECURITY |
      FLAG_TARGET_INFO;
  const flags = options.includeVersion ? baseFlags | FLAG_VERSION : baseFlags;
  const serverChallenge = options.serverChallenge ?? Buffer.from('0123456789abcdef', 'hex');
  const targetNameBytes =
    options.targetName === undefined
      ? Buffer.alloc(0)
      : Buffer.from(options.targetName, (flags & FLAG_UNICODE) !== 0 ? 'utf16le' : 'ascii');
  const targetInfo = options.targetInfo ?? MS_NLMP_4_2_4_TARGET_INFO;
  const headerLength = options.includeVersion ? 56 : 48;

  const buf = Buffer.alloc(headerLength + targetNameBytes.length + targetInfo.length);
  Buffer.from('NTLMSSP\0', 'ascii').copy(buf, 0);
  buf.writeUInt32LE(2, 8);
  buf.writeUInt16LE(targetNameBytes.length, 12);
  buf.writeUInt16LE(targetNameBytes.length, 14);
  buf.writeUInt32LE(headerLength, 16);
  buf.writeUInt32LE(flags >>> 0, 20);
  serverChallenge.copy(buf, 24);
  buf.writeUInt16LE(targetInfo.length, 40);
  buf.writeUInt16LE(targetInfo.length, 42);
  buf.writeUInt32LE(headerLength + targetNameBytes.length, 44);
  targetNameBytes.copy(buf, headerLength);
  targetInfo.copy(buf, headerLength + targetNameBytes.length);
  return buf;
}

interface DecodedField {
  len: number;
  maxLen: number;
  offset: number;
  bytes: Buffer;
}

function readAuthField(buf: Buffer, headerOffset: number): DecodedField {
  const len = buf.readUInt16LE(headerOffset);
  const maxLen = buf.readUInt16LE(headerOffset + 2);
  const offset = buf.readUInt32LE(headerOffset + 4);
  return {
    len,
    maxLen,
    offset,
    bytes: buf.subarray(offset, offset + len)
  };
}

function decodeNtlmHeader(header: string): Buffer {
  expect(header.startsWith('NTLM ')).toBe(true);
  return Buffer.from(header.slice('NTLM '.length), 'base64');
}

describe('ntlmNegotiate', () => {
  it('produces a Type 1 negotiate message with HTTP-only flags and neither domain nor workstation', () => {
    const header = ntlmNegotiate();
    const buf = decodeNtlmHeader(header);

    expect(buf).toHaveLength(32);
    expect(buf.subarray(0, 8).toString('ascii')).toBe('NTLMSSP\0');
    expect(buf.readUInt32LE(8)).toBe(1);

    const flags = buf.readUInt32LE(12);
    expect(flags & FLAG_UNICODE).toBe(FLAG_UNICODE);
    expect(flags & FLAG_OEM).toBe(FLAG_OEM);
    expect(flags & FLAG_REQUEST_TARGET).toBe(FLAG_REQUEST_TARGET);
    expect(flags & FLAG_NTLM).toBe(FLAG_NTLM);
    expect(flags & FLAG_EXTENDED_SESSIONSECURITY).toBe(FLAG_EXTENDED_SESSIONSECURITY);

    const forbiddenFlags =
      FLAG_SIGN |
      FLAG_SEAL |
      FLAG_DATAGRAM |
      FLAG_LM_KEY |
      FLAG_OEM_DOMAIN_SUPPLIED |
      FLAG_OEM_WORKSTATION_SUPPLIED |
      FLAG_ALWAYS_SIGN |
      FLAG_VERSION |
      FLAG_128 |
      FLAG_KEY_EXCH |
      FLAG_56;
    expect(flags & forbiddenFlags).toBe(0);

    // DomainNameFields (16..23) and WorkstationFields (24..31) must both be zeroed.
    expect(buf.subarray(16, 32).equals(Buffer.alloc(16))).toBe(true);
  });
});

describe('ntlmAuthenticate [MS-NLMP] 4.2.4 vector', () => {
  it('matches NTOWFv2, NTProofStr, and LmChallengeResponse byte for byte', () => {
    const responseKey = ntowfv2('Password', 'User', 'Domain');
    expect(responseKey.toString('hex')).toBe('0c868a403bfd7a93a3001ef22ef02e3f');
    expect(ntowfv2('Password', 'user', 'Domain')).toEqual(responseKey);
    expect(ntowfv2('Password', 'User', 'DOMAIN')).not.toEqual(responseKey);
    expect(ntowfv2('Password', 'User', '')).toHaveLength(16);

    const challengeHeader = `NTLM ${buildChallengeBytes({ targetName: 'Server' }).toString('base64')}`;
    const parsed = readNtlmChallenge([challengeHeader]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(parsed.challenge.targetName).toBe('Server');
    expect(parsed.challenge.timestamp).toBeUndefined();

    // FILETIME 0 corresponds to 1601-01-01T00:00:00Z (-11644473600000 ms since Unix epoch).
    const auth = ntlmAuthenticate({
      challenge: parsed.challenge,
      username: 'User',
      password: 'Password',
      domain: 'Domain',
      workstation: 'COMPUTER',
      clientChallenge: Buffer.alloc(8, 0xaa),
      now: -11_644_473_600_000
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const msg = decodeNtlmHeader(auth.header);
    expect(msg.subarray(0, 8).toString('ascii')).toBe('NTLMSSP\0');
    expect(msg.readUInt32LE(8)).toBe(3);

    const lmField = readAuthField(msg, 12);
    const ntField = readAuthField(msg, 20);

    expect(lmField.bytes.toString('hex')).toBe('86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
    expect(ntField.bytes.subarray(0, 16).toString('hex')).toBe('68cd0ab851e51c96aabc927bebef6a1c');
    expect(ntField.bytes.subarray(16, 24).toString('hex')).toBe('0101000000000000');
    expect(ntField.bytes.readBigUInt64LE(24)).toBe(0n);
    expect(ntField.bytes.subarray(32, 40).toString('hex')).toBe('aaaaaaaaaaaaaaaa');
    expect(ntField.bytes.subarray(44, 44 + MS_NLMP_4_2_4_TARGET_INFO.length)).toEqual(
      MS_NLMP_4_2_4_TARGET_INFO
    );
    expect(ntField.bytes.subarray(44 + MS_NLMP_4_2_4_TARGET_INFO.length)).toEqual(Buffer.alloc(4));
  });
});

describe('ntlmAuthenticate layout, timestamps, and encoding', () => {
  it('upper-cases a name one character for one', () => {
    const [key, other] = ['stra\u00dfe', 'STRA\u00dfE'].map(name => ntowfv2('p', name, ''));
    expect(key).toEqual(other);
    expect(key).not.toEqual(ntowfv2('p', 'STRASSE', ''));
  });

  it('places every Type 3 field at its declared offset and length with no overlap', () => {
    const parsed = readNtlmChallenge([
      `Basic realm="other", NTLM ${buildChallengeBytes({ targetName: 'CORP' }).toString('base64')}`
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const auth = ntlmAuthenticate({
      challenge: parsed.challenge,
      username: 'alice',
      password: 'secret-password',
      domain: 'CORP',
      workstation: 'WORKSTATION',
      clientChallenge: Buffer.from('0011223344556677', 'hex'),
      now: 1_700_000_000_000
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const msg = decodeNtlmHeader(auth.header);
    const fields = [
      { name: 'lm', ...readAuthField(msg, 12) },
      { name: 'nt', ...readAuthField(msg, 20) },
      { name: 'domain', ...readAuthField(msg, 28) },
      { name: 'user', ...readAuthField(msg, 36) },
      { name: 'workstation', ...readAuthField(msg, 44) },
      { name: 'sessionKey', ...readAuthField(msg, 52) }
    ];

    for (const field of fields) {
      expect(field.len).toBe(field.maxLen);
      expect(field.offset).toBeGreaterThanOrEqual(64);
      expect(field.offset + field.len).toBeLessThanOrEqual(msg.length);
    }

    const nonEmpty = fields
      .filter(field => field.len > 0)
      .sort((left, right) => left.offset - right.offset);
    for (let i = 1; i < nonEmpty.length; i += 1) {
      expect(nonEmpty[i - 1].offset + nonEmpty[i - 1].len).toBeLessThanOrEqual(nonEmpty[i].offset);
    }

    expect(fields[2].bytes.toString('utf16le')).toBe('CORP');
    expect(fields[3].bytes.toString('utf16le')).toBe('alice');
    expect(fields[4].bytes.toString('utf16le')).toBe('WORKSTATION');
    expect(fields[5].len).toBe(0);

    const authFlags = msg.readUInt32LE(60);
    expect(authFlags & (FLAG_SIGN | FLAG_SEAL | FLAG_ALWAYS_SIGN | FLAG_KEY_EXCH)).toBe(0);
  });

  it('uses MsvAvTimestamp in the blob and sends 24 zero bytes for LMv2 when present', () => {
    const serverTimestamp = 133_500_000_000_000_000n;
    const timestampBytes = Buffer.alloc(8);
    timestampBytes.writeBigUInt64LE(serverTimestamp, 0);

    const targetInfo = Buffer.concat([
      buildAvPair(0x0002, Buffer.from('Domain', 'utf16le')),
      buildAvPair(0x0007, timestampBytes),
      buildAvPair(0x0000, Buffer.alloc(0))
    ]);

    const parsed = readNtlmChallenge([
      `NTLM ${buildChallengeBytes({ targetInfo }).toString('base64')}`
    ]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.challenge.timestamp).toBe(serverTimestamp);

    const auth = ntlmAuthenticate({
      challenge: parsed.challenge,
      username: 'User',
      password: 'Password',
      domain: '',
      clientChallenge: Buffer.alloc(8, 0x55),
      now: 1_700_000_000_000
    });
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;

    const msg = decodeNtlmHeader(auth.header);
    const lmField = readAuthField(msg, 12);
    const ntField = readAuthField(msg, 20);

    expect(lmField.bytes).toEqual(Buffer.alloc(24));
    expect(ntField.bytes.readBigUInt64LE(24)).toBe(serverTimestamp);
  });

  it('handles non-ASCII names with Unicode negotiated and refuses them without leaking secrets when OEM-only', () => {
    const unicodeChallenge = readNtlmChallenge([
      `NTLM ${buildChallengeBytes({
        flags: FLAG_UNICODE | FLAG_REQUEST_TARGET | FLAG_NTLM | FLAG_TARGET_INFO
      }).toString('base64')}`
    ]);
    expect(unicodeChallenge.ok).toBe(true);
    if (!unicodeChallenge.ok) return;

    const unicodeAuth = ntlmAuthenticate({
      challenge: unicodeChallenge.challenge,
      username: 'Jäsøn',
      password: 'pässwörd',
      domain: 'Dömain',
      workstation: 'Höst',
      clientChallenge: Buffer.alloc(8, 0x11),
      now: 1_700_000_000_000
    });
    expect(unicodeAuth.ok).toBe(true);
    if (unicodeAuth.ok) {
      const msg = decodeNtlmHeader(unicodeAuth.header);
      expect(readAuthField(msg, 28).bytes.toString('utf16le')).toBe('Dömain');
      expect(readAuthField(msg, 36).bytes.toString('utf16le')).toBe('Jäsøn');
      expect(readAuthField(msg, 44).bytes.toString('utf16le')).toBe('Höst');
    }

    const oemChallenge = readNtlmChallenge([
      `NTLM ${buildChallengeBytes({
        flags: FLAG_OEM | FLAG_REQUEST_TARGET | FLAG_NTLM | FLAG_TARGET_INFO,
        targetName: 'OEMHOST'
      }).toString('base64')}`
    ]);
    expect(oemChallenge.ok).toBe(true);
    if (!oemChallenge.ok) return;
    expect(oemChallenge.challenge.targetName).toBe('OEMHOST');

    const oemAscii = ntlmAuthenticate({
      challenge: oemChallenge.challenge,
      username: 'alice',
      password: 'pässwörd',
      domain: 'CORP',
      workstation: 'WS1',
      clientChallenge: Buffer.alloc(8, 0x22),
      now: 1_700_000_000_000
    });
    expect(oemAscii.ok).toBe(true);
    if (oemAscii.ok) {
      const msg = decodeNtlmHeader(oemAscii.header);
      expect(readAuthField(msg, 28).bytes.toString('ascii')).toBe('CORP');
      expect(readAuthField(msg, 36).bytes.toString('ascii')).toBe('alice');
      expect(readAuthField(msg, 44).bytes.toString('ascii')).toBe('WS1');
    }

    for (const bad of [
      { username: 'Jäsøn', domain: 'CORP', workstation: 'WS1' },
      { username: 'alice', domain: 'Dömain', workstation: 'WS1' },
      { username: 'alice', domain: 'CORP', workstation: 'Höst' }
    ]) {
      const refused = ntlmAuthenticate({
        challenge: oemChallenge.challenge,
        username: bad.username,
        password: 'super-secret-password',
        domain: bad.domain,
        workstation: bad.workstation,
        clientChallenge: Buffer.alloc(8, 0x22),
        now: 1_700_000_000_000
      });
      expect(refused.ok).toBe(false);
      if (!refused.ok) {
        expect(refused.message).not.toContain(bad.username);
        expect(refused.message).not.toContain(bad.domain);
        expect(refused.message).not.toContain(bad.workstation);
        expect(refused.message).not.toContain('super-secret-password');
      }
    }
  });
});

describe('readNtlmChallenge hostile and malformed inputs', () => {
  it('refuses every truncation of a valid challenge without throwing', () => {
    const valid = buildChallengeBytes({ targetName: 'Server', includeVersion: true });
    expect(readNtlmChallenge([`NTLM ${valid.toString('base64')}`]).ok).toBe(true);

    for (let length = 0; length < valid.length; length += 1) {
      const truncated = valid.subarray(0, length);
      const result = readNtlmChallenge([`NTLM ${truncated.toString('base64')}`]);
      expect(result.ok).toBe(false);
    }
  });

  it('refuses missing, bare, oversized, invalid base64, wrongly typed, and incompatible challenges', () => {
    expect(readNtlmChallenge([]).ok).toBe(false);
    expect(readNtlmChallenge(['Basic realm="x"']).ok).toBe(false);
    expect(readNtlmChallenge(['NTLM']).ok).toBe(false);
    expect(readNtlmChallenge(['NTLM not!valid@base64']).ok).toBe(false);

    // Over 16 KB of base64 must be refused.
    const oversized = `NTLM ${'A'.repeat(16 * 1024 + 4)}`;
    const oversizedResult = readNtlmChallenge([oversized]);
    expect(oversizedResult.ok).toBe(false);

    // Wrong message type (Type 1 instead of Type 2).
    const type1 = buildChallengeBytes({});
    type1.writeUInt32LE(1, 8);
    expect(readNtlmChallenge([`NTLM ${type1.toString('base64')}`]).ok).toBe(false);

    // Wrong signature.
    const badSig = buildChallengeBytes({});
    badSig[0] = 0x00;
    expect(readNtlmChallenge([`NTLM ${badSig.toString('base64')}`]).ok).toBe(false);

    // Missing NTLMSSP_NEGOTIATE_TARGET_INFO flag.
    const noTargetInfoFlag = buildChallengeBytes({
      flags: FLAG_UNICODE | FLAG_REQUEST_TARGET | FLAG_NTLM
    });
    expect(readNtlmChallenge([`NTLM ${noTargetInfoFlag.toString('base64')}`]).ok).toBe(false);

    // LM key flag forbids NTLMv2.
    const lmKeyFlag = buildChallengeBytes({
      flags: FLAG_UNICODE | FLAG_NTLM | FLAG_TARGET_INFO | FLAG_LM_KEY
    });
    expect(readNtlmChallenge([`NTLM ${lmKeyFlag.toString('base64')}`]).ok).toBe(false);

    // Empty TargetInfo.
    const emptyTargetInfo = buildChallengeBytes({ targetInfo: Buffer.alloc(0) });
    expect(readNtlmChallenge([`NTLM ${emptyTargetInfo.toString('base64')}`]).ok).toBe(false);
  });

  it('refuses out-of-bounds offsets, overlapping payloads, odd UTF-16LE names, and bad AV pairs without leaking server bytes', () => {
    // TargetInfo offset pointing past end of buffer.
    const oobInfo = buildChallengeBytes({});
    oobInfo.writeUInt32LE(oobInfo.length + 10, 44);
    const oobResult = readNtlmChallenge([`NTLM ${oobInfo.toString('base64')}`]);
    expect(oobResult.ok).toBe(false);
    if (!oobResult.ok) {
      expect(oobResult.message).not.toContain('TlRM');
      expect(oobResult.message).not.toContain('Domain');
    }

    // TargetInfo offset pointing inside the fixed header.
    const headerOverlap = buildChallengeBytes({});
    headerOverlap.writeUInt32LE(16, 44);
    expect(readNtlmChallenge([`NTLM ${headerOverlap.toString('base64')}`]).ok).toBe(false);

    // TargetName and TargetInfo overlapping each other.
    const fieldOverlap = buildChallengeBytes({ targetName: 'Server' });
    fieldOverlap.writeUInt32LE(48, 44);
    expect(readNtlmChallenge([`NTLM ${fieldOverlap.toString('base64')}`]).ok).toBe(false);

    // Odd-length UTF-16LE TargetName.
    const oddUnicodeName = buildChallengeBytes({ targetName: 'Server' });
    oddUnicodeName.writeUInt16LE(3, 12);
    expect(readNtlmChallenge([`NTLM ${oddUnicodeName.toString('base64')}`]).ok).toBe(false);

    // AV pair with AvLen extending past TargetInfo.
    const badAvLen = Buffer.from('0100ffff410000000000', 'hex');
    expect(
      readNtlmChallenge([
        `NTLM ${buildChallengeBytes({ targetInfo: badAvLen }).toString('base64')}`
      ]).ok
    ).toBe(false);

    // MsvAvTimestamp with wrong length (4 instead of 8).
    const badTimestamp = Buffer.concat([
      buildAvPair(0x0007, Buffer.alloc(4)),
      buildAvPair(0x0000, Buffer.alloc(0))
    ]);
    expect(
      readNtlmChallenge([
        `NTLM ${buildChallengeBytes({ targetInfo: badTimestamp }).toString('base64')}`
      ]).ok
    ).toBe(false);

    // TargetInfo missing MsvAvEOL.
    const missingEol = buildAvPair(0x0001, Buffer.from('Server', 'utf16le'));
    expect(
      readNtlmChallenge([
        `NTLM ${buildChallengeBytes({ targetInfo: missingEol }).toString('base64')}`
      ]).ok
    ).toBe(false);
  });
});
