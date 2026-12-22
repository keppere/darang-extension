import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import {
  algorithmsFor,
  decideHostKey,
  fingerprintOf,
  keyTypeOf,
  preferredHostKeyTypes
} from './hostKeys';

/** A minimal SSH public-key blob: string(type) + string(payload). */
function blob(type: string, payload = 'key-material'): Buffer {
  const t = Buffer.from(type, 'ascii');
  const p = Buffer.from(payload, 'utf8');
  const out = Buffer.alloc(8 + t.length + p.length);
  out.writeUInt32BE(t.length, 0);
  t.copy(out, 4);
  out.writeUInt32BE(p.length, 4 + t.length);
  p.copy(out, 8 + t.length);
  return out;
}

describe('keyTypeOf', () => {
  it('reads the algorithm name at the start of the blob', () => {
    expect(keyTypeOf(blob('ssh-ed25519'))).toBe('ssh-ed25519');
  });

  it('does not trust a length that runs past the blob', () => {
    const bad = Buffer.from([0, 0, 1, 0, 0x61]);
    expect(keyTypeOf(bad)).toBe('unknown');
  });
});

describe('fingerprintOf', () => {
  it('matches OpenSSH: SHA256: plus unpadded base64', () => {
    const key = blob('ssh-ed25519');
    const expected = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
    expect(fingerprintOf(key)).toBe(`SHA256:${expected}`);
    expect(fingerprintOf(key)).not.toMatch(/=$/);
  });
});

describe('decideHostKey', () => {
  const ed = blob('ssh-ed25519', 'A');
  const trusted = [
    { keyType: 'ssh-ed25519', keyBase64: ed.toString('base64'), fingerprint: fingerprintOf(ed) }
  ];

  it('matches the exact key trusted for its type', () => {
    expect(decideHostKey(trusted, ed)).toEqual({ decision: 'match' });
  });

  it('flags a different key of a trusted type as a mismatch, naming the trusted fingerprint', () => {
    expect(decideHostKey(trusted, blob('ssh-ed25519', 'B'))).toEqual({
      decision: 'mismatch',
      expectedFingerprint: fingerprintOf(ed)
    });
  });

  it('treats a new key type as unknown, reporting which types the host normally uses', () => {
    expect(decideHostKey(trusted, blob('ecdsa-sha2-nistp256'))).toEqual({
      decision: 'unknown',
      knownTypes: ['ssh-ed25519']
    });
  });

  it('treats a never-seen host as unknown with no known types', () => {
    expect(decideHostKey([], ed)).toEqual({ decision: 'unknown', knownTypes: [] });
  });
});

describe('preferredHostKeyTypes', () => {
  it('asks for trusted types first', () => {
    expect(preferredHostKeyTypes(['ecdsa-sha2-nistp256'])[0]).toBe('ecdsa-sha2-nistp256');
  });

  it('pulls the rsa-sha2 signatures forward for a trusted RSA key, never SHA-1 ssh-rsa', () => {
    const types = preferredHostKeyTypes(['ssh-rsa']);
    expect(types.slice(0, 2)).toEqual(['rsa-sha2-512', 'rsa-sha2-256']);
    expect(types).not.toContain('ssh-rsa');
  });

  it('never offers a type ssh2 does not know, and lists each once', () => {
    const types = preferredHostKeyTypes(['made-up-type', 'ssh-ed25519']);
    expect(types).not.toContain('made-up-type');
    expect(new Set(types).size).toBe(types.length);
  });
});

describe('algorithmsFor', () => {
  it('leaves SHA-1 out by default', () => {
    const algos = algorithmsFor(['ssh-ed25519']);
    expect(algos.serverHostKey).not.toContain('ssh-rsa');
    expect(algos.hmac).toEqual({ remove: ['hmac-sha1-etm@openssh.com', 'hmac-sha1'] });
    expect(algos.kex).toBeUndefined();
  });

  it('lets a legacy host use ssh-rsa, hmac-sha1 and SHA-1 key exchange', () => {
    const algos = algorithmsFor(['ssh-rsa'], true);
    expect(algos.serverHostKey).toContain('ssh-rsa');
    expect(algos.hmac).toBeUndefined();
    expect(algos.kex).toEqual({
      append: ['diffie-hellman-group14-sha1', 'diffie-hellman-group-exchange-sha1']
    });
  });
});

describe('decideHostKey with revocations', () => {
  const blob = (type: string, extra = 'x') => {
    const name = Buffer.from(type);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(name.length);
    return Buffer.concat([len, name, Buffer.from(extra)]);
  };

  it('refuses a revoked key even when it is also trusted for the host', () => {
    const key = blob('ssh-ed25519');
    const entry = { keyType: 'ssh-ed25519', keyBase64: key.toString('base64'), fingerprint: 'f' };
    expect(decideHostKey([entry, { ...entry, revoked: true }], key)).toEqual({
      decision: 'revoked'
    });
  });

  it('does not count a revoked key as a known type', () => {
    const other = blob('ecdsa-sha2-nistp256', 'y');
    const revoked = {
      keyType: 'ecdsa-sha2-nistp256',
      keyBase64: other.toString('base64'),
      fingerprint: 'f',
      revoked: true
    };
    expect(decideHostKey([revoked], blob('ssh-ed25519'))).toEqual({
      decision: 'unknown',
      knownTypes: []
    });
  });
});
