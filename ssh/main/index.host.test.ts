import {
  unusedCallOp,
  unusedCloseStream,
  unusedOpenStream,
  unusedStartJob
} from '@host/main/testing/dialectOps';
import { describe, expect, it, vi } from 'vitest';
import { log as rootLog } from '@host/main/log';

const registeredWith: unknown[] = [];
const sshTunnelProvider = { id: 'ssh' };
vi.mock('./handlers', () => ({
  registerSshHandlers: (ipc: unknown) => registeredWith.push(ipc),
  sshTunnelProvider
}));
const closeAll = vi.fn();
const useWorkers = vi.fn();
vi.mock('./SshSessionManager', () => ({ sshSessionManager: { closeAll, useWorkers } }));
const createSshAccess = vi.fn();
vi.mock('./ai/sshAccess', () => ({ createSshAccess }));
const sshTools = [{ name: 'ssh_list' }];
vi.mock('./ai/sshTools', () => ({ sshTools }));
vi.mock('./ai/promptHint', () => ({ SSH_PROMPT_HINT: 'the SSH paragraph' }));

const { sshMain } = await import('./index');

describe('sshMain', () => {
  it('registers the SSH handlers, tunnel and assistant access, and closes sessions when core asks', async () => {
    const ipc = { handle: vi.fn(), trustedHandle: vi.fn() };
    const workers = { fork: vi.fn() };
    let closer: (() => void) | undefined;
    const log = rootLog.child('test');
    const tunnels: unknown[] = [];
    const accesses: Array<{ kind: string; open: (id: string) => unknown }> = [];
    const tools: unknown[] = [];
    const hints: Array<string | undefined> = [];
    await sshMain.activate({
      ipc,
      log,
      sessions: {
        onCloseAll: close => {
          closer = close;
          return { dispose: () => undefined };
        }
      },
      tunnels: {
        lease: vi.fn(),
        register: provider => {
          tunnels.push(provider);
          return { dispose: () => undefined };
        }
      },
      dialects: {
        register: () => ({ dispose: () => undefined }),
        callOp: unusedCallOp,
        openStream: unusedOpenStream,
        closeStream: unusedCloseStream,
        startJob: unusedStartJob
      },
      kinds: { register: () => ({ dispose: () => undefined }) },
      shared: { register: () => ({ dispose: () => undefined }) },
      workers,
      ai: {
        registerAccess: (kind, open) => {
          accesses.push({ kind, open });
          return { dispose: () => {} };
        },
        registerTools: (registered, hint) => {
          tools.push(...registered);
          hints.push(hint);
          return { dispose: () => {} };
        }
      }
    });
    expect(accesses.map(a => a.kind)).toEqual(['ssh']);
    void accesses[0].open('h1');
    expect(createSshAccess).toHaveBeenCalledWith('h1');
    expect(tools).toEqual(sshTools);
    expect(hints).toEqual(['the SSH paragraph']);
    expect(tunnels).toEqual([sshTunnelProvider]);
    expect(useWorkers).toHaveBeenCalledWith(workers);
    expect(registeredWith).toEqual([ipc]);
    closer?.();
    expect(closeAll).toHaveBeenCalledTimes(1);
  });
});
