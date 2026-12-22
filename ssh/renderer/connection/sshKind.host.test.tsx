// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SSH_HOST_DEFAULTS, type SshHostConfig } from '@ext/ssh/shared/types';
import { useSshStore } from '../ssh.store';
import { emptySshDraft, SSH_KIND, sshFromHost, toHost, validate } from './sshKind';

// The kind's modules reach bridges that read preload's API when they load.
vi.hoisted(() => {
  Object.assign(window, { electron: { connection: {}, query: {}, schema: {} } });
});

vi.mock('@renderer/bridge/api', () => ({ api: {}, invoke: vi.fn() }));
vi.mock('../ssh.api', () => ({ sshApi: {} }));

const identity = { name: 'box', environment: 'development' as const, color: '' };

const bare: SshHostConfig = {
  id: 'h1',
  name: 'box',
  kind: 'ssh',
  host: 'box.example',
  port: 22,
  user: 'ada',
  auth: { method: 'agent' }
};

beforeEach(() => useSshStore.setState({ hosts: [bare] }));

describe('SSH host defaults in the connection dialog', () => {
  it('fills a new host with the defaults, not empty fields', () => {
    const draft = emptySshDraft();
    expect(draft.port).toBe(22);
    expect(draft.keepaliveIntervalSec).toBe(SSH_HOST_DEFAULTS.keepaliveIntervalSec);
    expect(draft.terminal).toEqual({
      term: SSH_HOST_DEFAULTS.term,
      scrollback: SSH_HOST_DEFAULTS.scrollback
    });
  });

  it('shows the defaults for settings a saved host never set', () => {
    const { draft } = sshFromHost(bare);
    expect(draft.keepaliveIntervalSec).toBe(SSH_HOST_DEFAULTS.keepaliveIntervalSec);
    expect(draft.terminal?.term).toBe(SSH_HOST_DEFAULTS.term);
    expect(draft.terminal?.scrollback).toBe(SSH_HOST_DEFAULTS.scrollback);
  });

  it('keeps what the host chose', () => {
    const { draft } = sshFromHost({
      ...bare,
      keepaliveIntervalSec: 0,
      terminal: { term: 'vt100', scrollback: 200 }
    });
    expect(draft.keepaliveIntervalSec).toBe(0);
    expect(draft.terminal).toEqual({ term: 'vt100', scrollback: 200 });
  });

  it('stores nothing for an untouched default, so the host follows the default', () => {
    const saved = toHost(sshFromHost(bare).draft, identity, 'h1');
    expect(saved.keepaliveIntervalSec).toBeUndefined();
    expect(saved.terminal).toBeUndefined();
  });

  it('stores a changed value, and treats a cleared field as the default', () => {
    const draft = emptySshDraft();
    draft.host = 'box.example';
    draft.user = 'ada';
    draft.keepaliveIntervalSec = 10;
    draft.terminal = { term: '  ', scrollback: 1000 };
    const saved = toHost(draft, identity, 'h2');
    expect(saved.keepaliveIntervalSec).toBe(10);
    expect(saved.terminal).toEqual({ term: undefined, scrollback: 1000 });
  });

  it('keeps keep-alive off (0) — it is not the default', () => {
    const draft = { ...sshFromHost(bare).draft, keepaliveIntervalSec: 0 };
    expect(toHost(draft, identity, 'h1').keepaliveIntervalSec).toBe(0);
  });

  it('draft round trip via sshFromHost -> toHost keeps and clears remote and dynamic forwards', () => {
    const hostWithForwards: SshHostConfig = {
      ...bare,
      id: 'h-fwd',
      forwards: [{ id: 'l1', localPort: 5433, remoteHost: 'db.internal', remotePort: 5432 }],
      remoteForwards: [
        {
          id: 'r1',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3000
        }
      ],
      dynamicForwards: [{ id: 'd1', localPort: 1080 }]
    };
    useSshStore.setState({ hosts: [hostWithForwards] });

    // Round trip preserves forwards
    const { draft } = sshFromHost(hostWithForwards);
    expect(draft.forwards).toEqual(hostWithForwards.forwards);
    expect(draft.remoteForwards).toEqual(hostWithForwards.remoteForwards);
    expect(draft.dynamicForwards).toEqual(hostWithForwards.dynamicForwards);

    const saved = toHost(draft, identity, 'h-fwd');
    expect(saved.forwards).toEqual(hostWithForwards.forwards);
    expect(saved.remoteForwards).toEqual(hostWithForwards.remoteForwards);
    expect(saved.dynamicForwards).toEqual(hostWithForwards.dynamicForwards);

    // Emptied list removes them from the saved host (explicit undefined overriding existing)
    const clearedDraft = {
      ...draft,
      forwards: [],
      remoteForwards: [],
      dynamicForwards: []
    };
    const cleared = toHost(clearedDraft, identity, 'h-fwd');
    expect(cleared.forwards).toBeUndefined();
    expect(cleared.remoteForwards).toBeUndefined();
    expect(cleared.dynamicForwards).toBeUndefined();
  });
});

describe('SSH forwards validation', () => {
  const baseDraft = () => ({
    ...emptySshDraft(),
    host: 'box.example',
    user: 'ada'
  });

  it('accepts valid local, remote (including remotePort: 0), and dynamic forwards', () => {
    const draft = {
      ...baseDraft(),
      forwards: [{ id: 'l1', localPort: 5433, remoteHost: 'db.internal', remotePort: 5432 }],
      remoteForwards: [
        {
          id: 'r1',
          remotePort: 0,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3000
        },
        {
          id: 'r2',
          remotePort: 8080,
          remoteBindAddress: '0.0.0.0',
          targetHost: 'localhost',
          targetPort: 80
        }
      ],
      dynamicForwards: [{ id: 'd1', localPort: 1080 }]
    };
    const errors = validate(draft);
    expect(errors.forwards).toBeUndefined();
  });

  it('detects duplicate local ports across -L and -D and within -L', () => {
    const draft = {
      ...baseDraft(),
      forwards: [
        { id: 'l1', localPort: 5433, remoteHost: 'db1.internal', remotePort: 5432 },
        { id: 'l2', localPort: 5433, remoteHost: 'db2.internal', remotePort: 5432 }
      ],
      dynamicForwards: [{ id: 'd1', localPort: 5433 }]
    };
    const errors = validate(draft);
    expect(errors.forwards).toBeDefined();
    const msgs = Object.values(errors.forwards);
    expect(msgs.some(m => m.includes('Local forward #2') && m.includes('Port 5433'))).toBe(true);
    expect(msgs.some(m => m.includes('Dynamic forward #1') && m.includes('Port 5433'))).toBe(true);
  });

  it('detects duplicate remote bind address + port, but permits multiple remotePort: 0', () => {
    const draft = {
      ...baseDraft(),
      remoteForwards: [
        {
          id: 'r1',
          remotePort: 0,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3000
        },
        {
          id: 'r2',
          remotePort: 0,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3001
        },
        {
          id: 'r3',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3002
        },
        {
          id: 'r4',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '127.0.0.1',
          targetPort: 3003
        }
      ]
    };
    const errors = validate(draft);
    expect(errors.forwards).toBeDefined();
    const msgs = Object.values(errors.forwards);
    expect(
      msgs.some(
        m =>
          m.includes('Remote forward #4') &&
          m.includes('binds port 8080 on 127.0.0.1, which another remote forward already uses')
      )
    ).toBe(true);
    // Port 0 should not be flagged as duplicate
    expect(msgs.some(m => m.includes('binds port 0'))).toBe(false);
  });

  it('requires confirmation for non-loopback targetHost on remote forward', () => {
    const unconfirmed = {
      ...baseDraft(),
      remoteForwards: [
        {
          id: 'r1',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '192.168.1.50',
          targetPort: 3000
        }
      ]
    };
    const errors = validate(unconfirmed);
    expect(errors.forwards).toBeDefined();
    const msgs = Object.values(errors.forwards);
    expect(
      msgs.some(
        m =>
          m.includes('Remote forward #1') &&
          m.includes('targets 192.168.1.50, which is not on this computer') &&
          m.includes('Confirm it explicitly')
      )
    ).toBe(true);

    const confirmed = {
      ...baseDraft(),
      remoteForwards: [
        {
          id: 'r1',
          remotePort: 8080,
          remoteBindAddress: '127.0.0.1',
          targetHost: '192.168.1.50',
          targetPort: 3000,
          allowNonLoopbackTarget: true
        }
      ]
    };
    expect(validate(confirmed).forwards).toBeUndefined();
  });

  it('validates port bounds and required fields on forwards', () => {
    const invalid = {
      ...baseDraft(),
      forwards: [{ id: 'l1', localPort: 0, remoteHost: '', remotePort: 70000 }],
      dynamicForwards: [{ id: 'd1', localPort: 70000 }],
      remoteForwards: [
        {
          id: 'r1',
          remotePort: -1,
          remoteBindAddress: '127.0.0.1',
          targetHost: '',
          targetPort: 0
        }
      ]
    };
    const errors = validate(invalid);
    expect(errors.forwards).toBeDefined();
    const msgs = Object.values(errors.forwards);
    expect(msgs.some(m => m.includes('Local forward #1') && m.includes('local port'))).toBe(true);
    expect(
      msgs.some(m => m.includes('Local forward #1') && m.includes('remote host is required'))
    ).toBe(true);
    expect(msgs.some(m => m.includes('Local forward #1') && m.includes('remote port'))).toBe(true);
    expect(msgs.some(m => m.includes('Dynamic forward #1') && m.includes('local port'))).toBe(true);
    expect(msgs.some(m => m.includes('Remote forward #1') && m.includes('remote port'))).toBe(true);
    expect(
      msgs.some(m => m.includes('Remote forward #1') && m.includes('target host is required'))
    ).toBe(true);
    expect(msgs.some(m => m.includes('Remote forward #1') && m.includes('target port'))).toBe(true);
  });
});

describe('the name an SSH host is saved under when none is typed', () => {
  it('is user@host, or the host alone, and "New SSH host" before a host is typed', () => {
    expect(SSH_KIND.suggestName?.({ ...emptySshDraft(), host: 'box', user: 'me' })).toBe('me@box');
    expect(SSH_KIND.suggestName?.({ ...emptySshDraft(), host: 'box' })).toBe('box');
    expect(SSH_KIND.suggestName?.(emptySshDraft())).toBe('New SSH host');
  });
});
