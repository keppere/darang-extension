import { createHmac } from 'node:crypto';
import { parseAuthChallenges, type SigningFailure } from './common';
import { md4 } from './md4';

const NTLMSSP_SIGNATURE = Buffer.from('NTLMSSP\0', 'ascii');
const MESSAGE_TYPE_NEGOTIATE = 1;
const MESSAGE_TYPE_CHALLENGE = 2;
const MESSAGE_TYPE_AUTHENTICATE = 3;

const NEGOTIATE_HEADER_LENGTH = 32;
const CHALLENGE_MIN_LENGTH = 48;
const CHALLENGE_VERSION_LENGTH = 56;
const AUTHENTICATE_HEADER_LENGTH = 64;

const MAX_CHALLENGE_BASE64_LENGTH = 16 * 1024;
const MAX_SECURITY_BUFFER_LENGTH = 0xffff;
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

const FILETIME_EPOCH_OFFSET_TICKS = 116_444_736_000_000_000n;
const FILETIME_TICKS_PER_MS = 10_000n;
const MAX_UINT64 = 0xffffffffffffffffn;

const MSV_AV_EOL = 0x0000;
const MSV_AV_TIMESTAMP = 0x0007;

const FLAG_UNICODE = 0x00000001;
const FLAG_OEM = 0x00000002;
const FLAG_REQUEST_TARGET = 0x00000004;
const FLAG_DATAGRAM = 0x00000040;
const FLAG_LM_KEY = 0x00000080;
const FLAG_NTLM = 0x00000200;
const FLAG_EXTENDED_SESSIONSECURITY = 0x00080000;
const FLAG_TARGET_INFO = 0x00800000;
const FLAG_VERSION = 0x02000000;

/**
 * Only the flags HTTP NTLMv2 needs: Unicode or OEM encoding, target info request, NTLM, and
 * extended session security. Signing, sealing, key exchange, and MIC are intentionally omitted.
 */
const NEGOTIATE_FLAGS =
  FLAG_UNICODE | FLAG_OEM | FLAG_REQUEST_TARGET | FLAG_NTLM | FLAG_EXTENDED_SESSIONSECURITY;

export interface NtlmChallenge {
  serverChallenge: Uint8Array;
  flags: number;
  targetName: string;
  targetInfo: Uint8Array;
  /** Windows FILETIME (100-ns ticks since 1601-01-01 UTC) from `MsvAvTimestamp`, when present. */
  timestamp?: bigint;
}

export type ReadNtlmChallengeResult = { ok: true; challenge: NtlmChallenge } | SigningFailure;

export interface NtlmAuthenticateInput {
  challenge: NtlmChallenge;
  username: string;
  password: string;
  domain: string;
  workstation?: string;
  clientChallenge: Uint8Array;
  now: number;
}

export type NtlmAuthenticateResult = { ok: true; header: string } | SigningFailure;

interface SecurityBufferSlice {
  start: number;
  end: number;
  bytes: Buffer;
}

const failure = (message: string): SigningFailure => ({ ok: false, message });
const TRUNCATED = failure('The server NTLM challenge message is malformed or truncated.');
const BAD_FIELDS = failure('The server NTLM challenge contains invalid or out-of-bounds fields.');
const NO_TARGET_INFO = failure(
  'The server NTLM challenge is missing target information required for NTLMv2.'
);

function isAscii(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function asBufferView(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function validateChallengeFlags(flags: number): SigningFailure | undefined {
  if ((flags & FLAG_NTLM) === 0 || (flags & FLAG_LM_KEY) !== 0 || (flags & FLAG_DATAGRAM) !== 0) {
    return {
      ok: false,
      message: 'The server NTLM challenge does not allow NTLMv2 authentication.'
    };
  }
  if ((flags & FLAG_TARGET_INFO) === 0) {
    return NO_TARGET_INFO;
  }
  return undefined;
}

function readSecurityBuffer(
  buf: Buffer,
  fieldOffset: number,
  headerEnd: number
): SecurityBufferSlice | undefined {
  const len = buf.readUInt16LE(fieldOffset);
  // [MS-NLMP] §2.2.1.2 specifies that MaxLen (fieldOffset + 2) is ignored on receipt.
  const offset = buf.readUInt32LE(fieldOffset + 4);
  if (len === 0) {
    if (offset > buf.length) return undefined;
    return { start: offset, end: offset, bytes: Buffer.alloc(0) };
  }
  if (offset < headerEnd || offset + len > buf.length) {
    return undefined;
  }
  return { start: offset, end: offset + len, bytes: buf.subarray(offset, offset + len) };
}

function parseTargetInfo(targetInfo: Buffer): { ok: true; timestamp?: bigint } | SigningFailure {
  if (targetInfo.length === 0) {
    return NO_TARGET_INFO;
  }

  let offset = 0;
  let sawEol = false;
  let timestamp: bigint | undefined;

  while (offset < targetInfo.length) {
    if (offset + 4 > targetInfo.length) {
      return BAD_FIELDS;
    }
    const avId = targetInfo.readUInt16LE(offset);
    const avLen = targetInfo.readUInt16LE(offset + 2);
    offset += 4;
    if (offset + avLen > targetInfo.length) {
      return BAD_FIELDS;
    }
    if (avId === MSV_AV_EOL) {
      if (avLen !== 0) {
        return BAD_FIELDS;
      }
      sawEol = true;
      break;
    }
    if (avId === MSV_AV_TIMESTAMP) {
      if (avLen !== 8) {
        return BAD_FIELDS;
      }
      if (timestamp === undefined) {
        timestamp = targetInfo.readBigUInt64LE(offset);
      }
    }
    offset += avLen;
  }

  if (!sawEol || offset !== targetInfo.length) {
    return BAD_FIELDS;
  }
  return { ok: true, timestamp };
}

function parseChallengeBuffer(buf: Buffer): ReadNtlmChallengeResult {
  if (buf.length < 12 || !buf.subarray(0, 8).equals(NTLMSSP_SIGNATURE)) {
    return TRUNCATED;
  }
  if (buf.readUInt32LE(8) !== MESSAGE_TYPE_CHALLENGE) {
    return {
      ok: false,
      message: 'The server NTLM challenge does not have the expected challenge message type.'
    };
  }
  if (buf.length < 32) {
    return TRUNCATED;
  }

  const flags = buf.readUInt32LE(20);
  const flagFailure = validateChallengeFlags(flags);
  if (flagFailure) return flagFailure;

  const headerEnd = (flags & FLAG_VERSION) !== 0 ? CHALLENGE_VERSION_LENGTH : CHALLENGE_MIN_LENGTH;
  if (buf.length < headerEnd) {
    return TRUNCATED;
  }

  const targetNameField = readSecurityBuffer(buf, 12, headerEnd);
  const targetInfoField = readSecurityBuffer(buf, 40, headerEnd);
  if (targetNameField === undefined || targetInfoField === undefined) {
    return BAD_FIELDS;
  }
  if (targetInfoField.bytes.length === 0) {
    return NO_TARGET_INFO;
  }
  if (
    targetNameField.bytes.length > 0 &&
    targetNameField.start < targetInfoField.end &&
    targetInfoField.start < targetNameField.end
  ) {
    return BAD_FIELDS;
  }

  let targetName: string;
  if ((flags & FLAG_UNICODE) !== 0) {
    if (targetNameField.bytes.length % 2 !== 0) {
      return BAD_FIELDS;
    }
    targetName = targetNameField.bytes.toString('utf16le');
  } else {
    targetName = targetNameField.bytes.toString('latin1');
  }

  const parsedTargetInfo = parseTargetInfo(targetInfoField.bytes);
  if (!parsedTargetInfo.ok) return parsedTargetInfo;

  return {
    ok: true,
    challenge: {
      serverChallenge: Uint8Array.from(buf.subarray(24, 32)),
      flags,
      targetName,
      targetInfo: Uint8Array.from(targetInfoField.bytes),
      timestamp: parsedTargetInfo.timestamp
    }
  };
}

function filetimeFromUnixMs(nowMs: number): bigint | undefined {
  if (!Number.isFinite(nowMs)) return undefined;
  const ticks = BigInt(Math.trunc(nowMs)) * FILETIME_TICKS_PER_MS + FILETIME_EPOCH_OFFSET_TICKS;
  if (ticks < 0n || ticks > MAX_UINT64) return undefined;
  return ticks;
}

/** Builds the initial Type 1 `Authorization` header value (`NTLM <base64>`). */
export function ntlmNegotiate(): string {
  const message = Buffer.alloc(NEGOTIATE_HEADER_LENGTH);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(MESSAGE_TYPE_NEGOTIATE, 8);
  message.writeUInt32LE(NEGOTIATE_FLAGS >>> 0, 12);
  return `NTLM ${message.toString('base64')}`;
}

/** Parses `WWW-Authenticate` header values for an NTLMv2-compatible Type 2 challenge message. */
export function readNtlmChallenge(challenges: readonly string[]): ReadNtlmChallengeResult {
  const parsed = parseAuthChallenges(challenges);
  let sawNtlm = false;
  let firstFailure: SigningFailure | undefined;

  for (const candidate of parsed) {
    if (candidate.scheme !== 'ntlm') continue;
    sawNtlm = true;
    if (candidate.token68 === undefined) continue;

    if (candidate.token68.length > MAX_CHALLENGE_BASE64_LENGTH) {
      firstFailure ??= {
        ok: false,
        message: 'The server NTLM challenge exceeds the 16 KB size limit.'
      };
      continue;
    }
    if (candidate.token68.length % 4 !== 0 || !BASE64_PATTERN.test(candidate.token68)) {
      firstFailure ??= {
        ok: false,
        message: 'The server NTLM challenge is not valid base64.'
      };
      continue;
    }

    const result = parseChallengeBuffer(Buffer.from(candidate.token68, 'base64'));
    if (result.ok) return result;
    firstFailure ??= result;
  }

  if (firstFailure !== undefined) return firstFailure;
  if (sawNtlm) {
    return {
      ok: false,
      message: 'The server NTLM challenge did not include a challenge message.'
    };
  }
  return {
    ok: false,
    message: 'The server response did not include an NTLM authentication challenge.'
  };
}

/** As Windows does it: one character stays one, so `ß` does not become `SS`. */
const upperCased = (text: string): string =>
  [...text]
    .map(character => {
      const upper = character.toUpperCase();
      return upper.length === character.length ? upper : character;
    })
    .join('');

/** Computes the 16-byte NTLMv2 response key (`NTOWFv2` per [MS-NLMP] §3.3.2). */
export function ntowfv2(password: string, username: string, domain: string): Buffer {
  const ntHash = md4(Buffer.from(password, 'utf16le'));
  const identity = Buffer.from(`${upperCased(username)}${domain}`, 'utf16le');
  return createHmac('md5', ntHash).update(identity).digest();
}

/** Builds the Type 3 NTLMv2 `Authorization` header value (`NTLM <base64>`). */
export function ntlmAuthenticate(input: NtlmAuthenticateInput): NtlmAuthenticateResult {
  const { challenge, username, password, domain, clientChallenge, now } = input;
  const workstation = input.workstation ?? '';

  const flagFailure = validateChallengeFlags(challenge.flags);
  if (flagFailure) return flagFailure;
  if (challenge.serverChallenge.length !== 8) {
    return { ok: false, message: 'The NTLM server challenge must be 8 bytes.' };
  }
  if (clientChallenge.length !== 8) {
    return { ok: false, message: 'The NTLM client challenge must be 8 bytes.' };
  }

  const targetInfoView = asBufferView(challenge.targetInfo);
  const parsedTargetInfo = parseTargetInfo(targetInfoView);
  if (!parsedTargetInfo.ok) return parsedTargetInfo;

  let timestamp: bigint;
  let hasServerTimestamp: boolean;
  if (challenge.timestamp !== undefined) {
    if (challenge.timestamp < 0n || challenge.timestamp > MAX_UINT64) {
      return { ok: false, message: 'The timestamp for NTLM authentication is out of range.' };
    }
    timestamp = challenge.timestamp;
    hasServerTimestamp = true;
  } else if (parsedTargetInfo.timestamp !== undefined) {
    timestamp = parsedTargetInfo.timestamp;
    hasServerTimestamp = true;
  } else {
    const computed = filetimeFromUnixMs(now);
    if (computed === undefined) {
      return { ok: false, message: 'The timestamp for NTLM authentication is out of range.' };
    }
    timestamp = computed;
    hasServerTimestamp = false;
  }

  const useUnicode = (challenge.flags & FLAG_UNICODE) !== 0;
  if (!useUnicode && (!isAscii(username) || !isAscii(domain) || !isAscii(workstation))) {
    return {
      ok: false,
      message:
        'The server did not negotiate Unicode NTLM, so non-ASCII account, domain, or workstation names cannot be sent.'
    };
  }

  const textEncoding = useUnicode ? 'utf16le' : 'ascii';
  const domainBytes = Buffer.from(domain, textEncoding);
  const userBytes = Buffer.from(username, textEncoding);
  const workstationBytes = Buffer.from(workstation, textEncoding);

  const responseKey = ntowfv2(password, username, domain);

  // Per [MS-NLMP] §3.1.5.1.2, send 24 zero bytes for LMv2 when MsvAvTimestamp is present.
  const lmResponse = hasServerTimestamp
    ? Buffer.alloc(24)
    : Buffer.concat([
        createHmac('md5', responseKey)
          .update(challenge.serverChallenge)
          .update(clientChallenge)
          .digest(),
        clientChallenge
      ]);

  const temp = Buffer.alloc(32 + targetInfoView.length);
  temp[0] = 0x01;
  temp[1] = 0x01;
  temp.writeBigUInt64LE(timestamp, 8);
  temp.set(clientChallenge, 16);
  temp.set(targetInfoView, 28);

  const ntProofStr = createHmac('md5', responseKey)
    .update(challenge.serverChallenge)
    .update(temp)
    .digest();
  const ntResponse = Buffer.concat([ntProofStr, temp]);

  if (
    domainBytes.length > MAX_SECURITY_BUFFER_LENGTH ||
    userBytes.length > MAX_SECURITY_BUFFER_LENGTH ||
    workstationBytes.length > MAX_SECURITY_BUFFER_LENGTH ||
    ntResponse.length > MAX_SECURITY_BUFFER_LENGTH
  ) {
    return {
      ok: false,
      message: 'An NTLM authentication field exceeds the maximum protocol length.'
    };
  }

  let authFlags = (useUnicode ? FLAG_UNICODE : FLAG_OEM) | FLAG_NTLM | FLAG_TARGET_INFO;
  if ((challenge.flags & FLAG_REQUEST_TARGET) !== 0) {
    authFlags |= FLAG_REQUEST_TARGET;
  }
  if ((challenge.flags & FLAG_EXTENDED_SESSIONSECURITY) !== 0) {
    authFlags |= FLAG_EXTENDED_SESSIONSECURITY;
  }

  const totalLength =
    AUTHENTICATE_HEADER_LENGTH +
    domainBytes.length +
    userBytes.length +
    workstationBytes.length +
    lmResponse.length +
    ntResponse.length;

  const message = Buffer.alloc(totalLength);
  NTLMSSP_SIGNATURE.copy(message, 0);
  message.writeUInt32LE(MESSAGE_TYPE_AUTHENTICATE, 8);

  let cursor = AUTHENTICATE_HEADER_LENGTH;
  const writeField = (headerOffset: number, payload: Buffer): void => {
    message.writeUInt16LE(payload.length, headerOffset);
    message.writeUInt16LE(payload.length, headerOffset + 2);
    message.writeUInt32LE(cursor, headerOffset + 4);
    payload.copy(message, cursor);
    cursor += payload.length;
  };

  writeField(28, domainBytes);
  writeField(36, userBytes);
  writeField(44, workstationBytes);
  writeField(12, lmResponse);
  writeField(20, ntResponse);
  // Key exchange is never negotiated, so EncryptedRandomSessionKey stays empty.
  message.writeUInt16LE(0, 52);
  message.writeUInt16LE(0, 54);
  message.writeUInt32LE(cursor, 56);
  message.writeUInt32LE(authFlags >>> 0, 60);

  return { ok: true, header: `NTLM ${message.toString('base64')}` };
}
