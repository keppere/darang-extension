import {
  unusedCallOp,
  unusedCloseStream,
  unusedOpenStream,
  unusedStartJob
} from '@host/main/testing/dialectOps';
import { describe, expect, it, vi } from 'vitest';
import type { MainContext } from '@host/main/lifecycle';
import { createLogger } from '@shared/utils/logger';

describe('whiteboardMain', () => {
  it('registers whiteboardShared via ctx.shared.register on activate', async () => {
    vi.resetModules();
    const { registerSharedContribution, installedSharedContributions } =
      await import('@host/shared/sharedContributions');
    const { whiteboardShared } = await import('../shared');
    const { whiteboardMain } = await import('./index');

    const noop = () => ({ dispose: () => undefined });
    const ctx: MainContext = {
      ipc: { handle: vi.fn(), trustedHandle: vi.fn() },
      log: createLogger('test', { write: () => undefined }, 'error'),
      sessions: { onCloseAll: () => ({ dispose: () => undefined }) },
      tunnels: { register: () => ({ dispose: () => undefined }), lease: vi.fn() },
      dialects: {
        register: noop,
        callOp: unusedCallOp,
        openStream: unusedOpenStream,
        closeStream: unusedCloseStream,
        startJob: unusedStartJob
      },
      kinds: { register: noop },
      shared: { register: registerSharedContribution },
      workers: { fork: vi.fn() },
      ai: { registerAccess: noop, registerTools: noop }
    };

    await whiteboardMain.activate(ctx);
    expect(installedSharedContributions()).toContain(whiteboardShared);
  });
});
