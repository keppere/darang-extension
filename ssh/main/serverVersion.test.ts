import { describe, expect, it } from 'vitest';
import type { Client } from 'ssh2';
import { readServerVersion } from './serverVersion';

const clientWith = (remoteVer: unknown) => ({ _remoteVer: remoteVer }) as unknown as Client;

describe('readServerVersion', () => {
  it('reads the software the server named', () => {
    expect(readServerVersion(clientWith('OpenSSH_9.6p1'))).toBe('OpenSSH_9.6p1');
  });

  it('gives nothing when ssh2 has none, or keeps it in another shape', () => {
    expect(readServerVersion(clientWith(undefined))).toBeUndefined();
    expect(readServerVersion(clientWith(42))).toBeUndefined();
    expect(readServerVersion({} as Client)).toBeUndefined();
    // Before a client exists, or after it is torn down.
    expect(readServerVersion(undefined)).toBeUndefined();
    expect(readServerVersion(null)).toBeUndefined();
    expect(readServerVersion(clientWith('   '))).toBeUndefined();
  });

  it('keeps printable text only, and bounds it: the server is not trusted', () => {
    expect(readServerVersion(clientWith('Open\u001b[2JSSH\u0000_9\r\n'))).toBe('Open[2JSSH_9');
    expect(readServerVersion(clientWith('x'.repeat(500)))?.length).toBe(64);
  });
});
