import { describe, expect, it, vi } from 'vitest';
import type { MainContext } from '@host/main/lifecycle';
import { registerMongoHandlers, stopMongoJobs } from './handlers';

type Handler = (req: unknown, event: { sender: unknown }) => Promise<unknown>;
type StartJob = MainContext['dialects']['startJob'];

const sender = { id: 1 };
const preview = {
  connectionId: 'c1',
  job: 'mongo.importPreview',
  req: { filePath: '/tmp/a.jsonl' }
};

function activate(startJob: ReturnType<typeof vi.fn<StartJob>>) {
  const handlers = new Map<string, Handler>();
  registerMongoHandlers({
    ipc: { handle: (channel: string, handler: Handler) => handlers.set(channel, handler) },
    dialects: { callOp: vi.fn(), startJob }
  } as unknown as MainContext);
  return async (request: unknown) => handlers.get('mongodb:start-job')?.(request, { sender });
}

describe('mongodb:start-job', () => {
  it('starts the job for the window that asked, with only the fields it knows', async () => {
    const startJob = vi.fn<StartJob>(async () => ({ jobId: 'j1', settled: Promise.resolve() }));
    const start = activate(startJob);
    await expect(
      start({ ...preview, req: { ...preview.req, isAdmin: true }, extra: 1 })
    ).resolves.toEqual({ jobId: 'j1' });
    expect(startJob).toHaveBeenCalledWith('c1', 'mongo.importPreview', preview.req, {
      owner: sender,
      signal: expect.any(AbortSignal)
    });
  });

  it('refuses an unknown job, a missing connection and a request that does not fit', async () => {
    const startJob = vi.fn<StartJob>();
    const start = activate(startJob);
    await expect(start({ ...preview, job: 'toString' })).rejects.toThrow('unknown job');
    await expect(start({ ...preview, connectionId: '' })).rejects.toThrow('connectionId is empty');
    await expect(start({ ...preview, req: { filePath: '' } })).rejects.toThrow('filePath');
    expect(startJob).not.toHaveBeenCalled();
  });

  it('stops the jobs under way and waits for them when the pack is turned off', async () => {
    let settle = () => {};
    const settled = new Promise<void>(resolve => {
      settle = resolve;
    });
    const startJob = vi.fn<StartJob>(async () => ({ jobId: 'j1', settled }));
    await activate(startJob)(preview);

    let hasStopped = false;
    const stopped = stopMongoJobs().then(() => {
      hasStopped = true;
    });
    expect(startJob.mock.calls[0][3].signal?.aborted).toBe(true);
    await Promise.resolve();
    expect(hasStopped).toBe(false);
    settle();
    await stopped;
    expect(hasStopped).toBe(true);
  });
});
