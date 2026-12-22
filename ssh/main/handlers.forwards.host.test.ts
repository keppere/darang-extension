import { describe, it, expect, vi } from 'vitest';
import type { SshHostConfig } from '@ext/ssh/shared/types';

vi.mock('electron', () => ({
  app: {
    on: vi.fn(),
    getPath: vi.fn(() => '/tmp')
  },
  ipcMain: {
    handle: vi.fn()
  }
}));

import {
  normalizeForStorage,
  normalizeForwards,
  normalizeRemoteForwards,
  normalizeDynamicForwards,
  validate
} from './handlers';

function baseHost(overrides?: Partial<SshHostConfig>): SshHostConfig {
  return {
    id: 'host-1',
    name: 'Production Server',
    kind: 'ssh',
    host: 'ssh.example.com',
    port: 22,
    user: 'ubuntu',
    auth: { method: 'password', password: 'secret-password' },
    ...overrides
  };
}

describe('ssh.handler normalisation and validation', () => {
  describe('older-shaped host (only forwards)', () => {
    it('normalizes an older-shaped host without touching or inventing new arrays', () => {
      const older = baseHost({
        forwards: [
          { id: 'f1', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80 },
          // Invalid forward that should be silently filtered out (existing behaviour)
          { id: 'f2', localPort: 99999, remoteHost: '127.0.0.1', remotePort: 80 }
        ]
      });

      const normalized = normalizeForStorage(older);
      expect(normalized.forwards).toEqual([
        { id: 'f1', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80 }
      ]);
      expect(normalized.remoteForwards).toBeUndefined();
      expect(normalized.dynamicForwards).toBeUndefined();
    });

    it('filters out duplicates and empty hosts in forwards as before', () => {
      const forwards = normalizeForwards([
        { id: 'f1', localPort: 3000, remoteHost: 'localhost', remotePort: 3000 },
        { id: 'f2', localPort: 3000, remoteHost: 'duplicate', remotePort: 4000 },
        { id: 'f3', localPort: 5000, remoteHost: '   ', remotePort: 5000 }
      ]);
      expect(forwards).toEqual([
        { id: 'f1', localPort: 3000, remoteHost: 'localhost', remotePort: 3000 }
      ]);
    });
  });

  describe('new arrays survive normalisation', () => {
    it('normalizes remoteForwards and dynamicForwards, trimming strings and assigning IDs', () => {
      const host = baseHost({
        remoteForwards: [
          {
            id: 'r1',
            remotePort: 8080,
            remoteBindAddress: ' 127.0.0.1 ',
            targetHost: '  localhost ',
            targetPort: 3000
          },
          {
            id: '',
            remotePort: 0, // dynamic allocation allowed
            targetHost: 'internal.db',
            targetPort: 5432,
            allowNonLoopbackTarget: true
          }
        ],
        dynamicForwards: [
          { id: 'd1', localPort: 1080 },
          { id: '', localPort: 1081 }
        ]
      });

      const normalized = normalizeForStorage(host);
      expect(normalized.remoteForwards).toHaveLength(2);
      expect(normalized.remoteForwards![0]).toEqual({
        id: 'r1',
        remotePort: 8080,
        remoteBindAddress: '127.0.0.1',
        targetHost: 'localhost',
        targetPort: 3000
      });
      expect(normalized.remoteForwards![1].id).toBeTruthy();
      expect(normalized.remoteForwards![1].remotePort).toBe(0);
      expect(normalized.remoteForwards![1].targetHost).toBe('internal.db');
      expect(normalized.remoteForwards![1].targetPort).toBe(5432);

      expect(normalized.dynamicForwards).toHaveLength(2);
      expect(normalized.dynamicForwards![0]).toEqual({ id: 'd1', localPort: 1080 });
      expect(normalized.dynamicForwards![1].id).toBeTruthy();
      expect(normalized.dynamicForwards![1].localPort).toBe(1081);
    });

    it('rejects two remote forwards that bind the same address and fixed port', () => {
      const rf = (id: string, bind?: string) => ({
        id,
        remotePort: 8080,
        ...(bind ? { remoteBindAddress: bind } : {}),
        targetHost: '127.0.0.1',
        targetPort: 3000
      });
      expect(() => normalizeRemoteForwards([rf('a'), rf('b')])).toThrow(/already uses/);
      expect(() => normalizeRemoteForwards([rf('a'), rf('b', '127.0.0.1')])).toThrow(
        /already uses/
      );
      // Different bind address, or server-chosen port 0: not a duplicate.
      expect(normalizeRemoteForwards([rf('a'), rf('b', '0.0.0.0')])).toHaveLength(2);
      const zero = (id: string) => ({ ...rf(id), remotePort: 0 });
      expect(normalizeRemoteForwards([zero('a'), zero('b')])).toHaveLength(2);
    });

    it('returns undefined when remoteForwards or dynamicForwards are empty', () => {
      expect(normalizeRemoteForwards([])).toBeUndefined();
      expect(normalizeDynamicForwards([])).toBeUndefined();
    });
  });

  describe('uniqueness across -L and -D', () => {
    it('rejects duplicate localPort between -L (forwards) and -D (dynamicForwards)', () => {
      const host = baseHost({
        forwards: [{ id: 'f1', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80 }],
        dynamicForwards: [{ id: 'd1', localPort: 8080 }]
      });

      expect(() => validate(host)).toThrow(
        /Port 8080 is used by more than one local or dynamic forward/
      );
      expect(() => normalizeForStorage(host)).toThrow(
        /Port 8080 is used by more than one local or dynamic forward/
      );
    });

    it('rejects duplicate localPort within dynamicForwards', () => {
      const host = baseHost({
        dynamicForwards: [
          { id: 'd1', localPort: 1080 },
          { id: 'd2', localPort: 1080 }
        ]
      });

      expect(() => validate(host)).toThrow(
        /Port 1080 is used by more than one local or dynamic forward/
      );
    });

    it('allows identical localPort in remoteForwards (-R) and local/dynamic forwards (-L/-D)', () => {
      const host = baseHost({
        forwards: [{ id: 'f1', localPort: 8080, remoteHost: '127.0.0.1', remotePort: 80 }],
        remoteForwards: [{ id: 'r1', remotePort: 8080, targetHost: '127.0.0.1', targetPort: 8080 }]
      });

      expect(() => validate(host)).not.toThrow();
    });
  });

  describe('validation of remoteForwards and dynamicForwards', () => {
    it('allows remotePort 0 (dynamic allocation) for remoteForwards', () => {
      const normalized = normalizeRemoteForwards([
        { id: 'r1', remotePort: 0, targetHost: '127.0.0.1', targetPort: 3000 }
      ]);
      expect(normalized?.[0].remotePort).toBe(0);
    });

    it('rejects invalid remotePort < 0 or > 65535', () => {
      expect(() =>
        normalizeRemoteForwards([
          { id: 'r1', remotePort: -1, targetHost: '127.0.0.1', targetPort: 3000 }
        ])
      ).toThrow(/remote port must be a number between 0 and 65535/);

      expect(() =>
        normalizeRemoteForwards([
          { id: 'r1', remotePort: 65536, targetHost: '127.0.0.1', targetPort: 3000 }
        ])
      ).toThrow(/remote port must be a number between 0 and 65535/);
    });

    it('rejects invalid targetPort < 1 or > 65535', () => {
      expect(() =>
        normalizeRemoteForwards([
          { id: 'r1', remotePort: 8080, targetHost: '127.0.0.1', targetPort: 0 }
        ])
      ).toThrow(/target port must be a number between 1 and 65535/);
    });

    it('rejects missing or empty targetHost', () => {
      expect(() =>
        normalizeRemoteForwards([
          { id: 'r1', remotePort: 8080, targetHost: '   ', targetPort: 3000 }
        ])
      ).toThrow(/target host is required/);
    });

    it('rejects invalid dynamic localPort < 1 or > 65535', () => {
      expect(() => normalizeDynamicForwards([{ id: 'd1', localPort: 0 }])).toThrow(
        /local port must be a number between 1 and 65535/
      );
      expect(() => normalizeDynamicForwards([{ id: 'd1', localPort: 70000 }])).toThrow(
        /local port must be a number between 1 and 65535/
      );
    });
  });
});

describe('ssh.handler remote forward targets', () => {
  const host = (rf: Record<string, unknown>) =>
    ({
      id: 'h1',
      kind: 'ssh',
      name: 'h',
      host: 'example.org',
      user: 'u',
      port: 22,
      auth: { method: 'password', savePassword: false },
      remoteForwards: [{ id: 'r', remotePort: 8080, targetPort: 3000, ...rf }]
    }) as never;

  it('refuses a target that is not on this computer unless it was confirmed', () => {
    expect(() => normalizeForStorage(host({ targetHost: '192.168.1.20' }))).toThrow(
      /not on this computer/
    );
    expect(() => normalizeForStorage(host({ targetHost: 'internal.db' }))).toThrow();
  });

  it('keeps a confirmed non-loopback target and its flag', () => {
    const out = normalizeForStorage(
      host({ targetHost: '192.168.1.20', allowNonLoopbackTarget: true })
    );
    expect(out.remoteForwards![0]).toMatchObject({
      targetHost: '192.168.1.20',
      allowNonLoopbackTarget: true
    });
  });

  it('accepts loopback targets without the flag and does not add it', () => {
    for (const targetHost of ['127.0.0.1', 'localhost', '::1']) {
      const out = normalizeForStorage(host({ targetHost }));
      expect(out.remoteForwards![0].allowNonLoopbackTarget).toBeUndefined();
    }
  });

  it('normalises bracketed [::1] to unbracketed ::1', () => {
    const out = normalizeForStorage(host({ targetHost: '[::1]' }));
    expect(out.remoteForwards![0].targetHost).toBe('::1');
    expect(out.remoteForwards![0].allowNonLoopbackTarget).toBeUndefined();
  });
});
