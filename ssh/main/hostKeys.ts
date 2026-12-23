import { createHash } from 'crypto';
import type { SshHostKeyInfo, SshKnownHost } from '@ext/ssh/shared/types';

/**
 * The key type named inside a raw SSH public-key blob (RFC 4253 §6.6): the blob
 * starts with a uint32 length and that many bytes of algorithm name.
 */
export function keyTypeOf(key: Buffer): string {
  if (key.length < 4) return 'unknown';
  const len = key.readUInt32BE(0);
  if (len === 0 || len > 64 || key.length < 4 + len) return 'unknown';
  return key.subarray(4, 4 + len).toString('ascii');
}

/** OpenSSH's fingerprint form: `SHA256:` + unpadded base64 of the key blob's SHA-256. */
export function fingerprintOf(key: Buffer): string {
  return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
}

/** How a hop's trusted keys are keyed when handed to the DB tunnel: `host:port`, host lower-cased. */
export const knownHostsKey = (host: string, port: number) => `${host.trim().toLowerCase()}:${port}`;

export function hostKeyInfo(key: Buffer): SshHostKeyInfo {
  return { keyType: keyTypeOf(key), fingerprint: fingerprintOf(key) };
}

export type HostKeyDecision =
  | { decision: 'match' }
  /** Never seen for this key type. `knownTypes` non-empty means the host has other trusted types. */
  | { decision: 'unknown'; knownTypes: string[] }
  /** A different key than the one trusted for this type: possible impersonation. */
  | { decision: 'mismatch'; expectedFingerprint: string }
  /** Revoked (@revoked): refused outright, for every host. */
  | { decision: 'revoked' };

/**
 * What to do with the key a server presented, given what this device trusts
 * for that host and port.
 *
 * Same rules as OpenSSH's known_hosts: a key is trusted per (host, port, type).
 * A different key of a trusted type is a mismatch and never silently accepted.
 * A type the host has not used before is "unknown", with the already-trusted
 * types reported so the prompt can warn that the host normally presents
 * something else (the connection also asks for known types first — see
 * `preferredHostKeyTypes`).
 */
export function decideHostKey(
  entries: readonly Pick<SshKnownHost, 'keyType' | 'keyBase64' | 'fingerprint' | 'revoked'>[],
  key: Buffer
): HostKeyDecision {
  const presented = key.toString('base64');
  if (entries.some(k => k.revoked && k.keyBase64 === presented)) return { decision: 'revoked' };
  const known = entries.filter(k => !k.revoked);
  const keyType = keyTypeOf(key);
  const sameType = known.find(k => k.keyType === keyType);
  if (sameType) {
    return sameType.keyBase64 === presented
      ? { decision: 'match' }
      : { decision: 'mismatch', expectedFingerprint: sameType.fingerprint };
  }
  return { decision: 'unknown', knownTypes: [...new Set(known.map(k => k.keyType))] };
}

/**
 * Server host-key algorithms, in preference order. `ssh-rsa` (an RSA key
 * signed with SHA-1) is not here: OpenSSH stopped offering it in 8.8, and an
 * RSA host key still works through rsa-sha2-*. Legacy hosts opt back in.
 */
const DEFAULT_HOST_KEY_TYPES = [
  'ssh-ed25519',
  'ecdsa-sha2-nistp256',
  'ecdsa-sha2-nistp384',
  'ecdsa-sha2-nistp521',
  'rsa-sha2-512',
  'rsa-sha2-256'
];

/** SHA-1 algorithms ssh2 would otherwise offer or accept, allowed only for a legacy host. */
const SHA1_MACS = ['hmac-sha1-etm@openssh.com', 'hmac-sha1'];
const LEGACY_KEX = ['diffie-hellman-group14-sha1', 'diffie-hellman-group-exchange-sha1'];

/**
 * ssh2's `algorithms` for a connection: host-key types ordered by what this
 * device already trusts, and SHA-1 left out unless the host is marked legacy
 * (an old appliance that speaks nothing newer).
 */
export function algorithmsFor(knownTypes: readonly string[], legacy = false) {
  const serverHostKey = preferredHostKeyTypes(knownTypes);
  if (legacy) serverHostKey.push('ssh-rsa');
  return {
    serverHostKey,
    hmac: legacy ? undefined : { remove: SHA1_MACS },
    kex: legacy ? { append: LEGACY_KEX } : undefined
  };
}

/**
 * Host-key algorithms to offer, already-trusted types first.
 *
 * Asking for the type this device already trusts means an honest server keeps
 * presenting the key we can verify, instead of a newer type we would have to
 * prompt about. An RSA key is stored as `ssh-rsa` but negotiated as
 * `rsa-sha2-*`, so those are pulled forward together.
 */
export function preferredHostKeyTypes(knownTypes: readonly string[]): string[] {
  const first = new Set<string>();
  for (const type of knownTypes) {
    if (type === 'ssh-rsa') {
      first.add('rsa-sha2-512');
      first.add('rsa-sha2-256');
      continue;
    }
    first.add(type);
  }
  return [...first, ...DEFAULT_HOST_KEY_TYPES.filter(t => !first.has(t))].filter(t =>
    DEFAULT_HOST_KEY_TYPES.includes(t)
  );
}
