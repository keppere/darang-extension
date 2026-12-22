import { describe, expect, it, vi } from 'vitest';

const opened = { socketPath: '/tmp/darang-tunnel-x/s', closed: true, close: vi.fn() };
const openDbTunnel = vi.fn(async () => opened);
vi.mock('./dbTunnel', () => ({ openDbTunnel }));

const { openWorkerTunnel } = await import('./dbTunnelOpener');

const spec = {
  chain: [
    {
      id: 'h1',
      name: 'Bastion',
      kind: 'ssh',
      host: 'b',
      port: 22,
      user: 'u',
      auth: { method: 'agent' }
    }
  ],
  known: {},
  target: { host: 'db', port: 5432 }
};

describe('the DB worker SSH tunnel opener', () => {
  it('refuses a request that is not a tunnel spec, without dialling', async () => {
    await expect(openWorkerTunnel({ chain: 'x' })).rejects.toThrow('malformed');
    await expect(openWorkerTunnel(null)).rejects.toThrow('malformed');
    expect(openDbTunnel).not.toHaveBeenCalled();
  });

  it('opens the chain and words a dropped tunnel with the last host name', async () => {
    const tunnel = await openWorkerTunnel(spec);
    expect(openDbTunnel).toHaveBeenCalledWith(spec);
    expect(tunnel.socketPath).toBe(opened.socketPath);
    const lost = Object.assign(new Error(`connect ENOENT ${opened.socketPath}`), {
      code: 'ENOENT'
    });
    expect((tunnel.explainFailure(lost) as Error).message).toContain('"Bastion" was closed');
    tunnel.close();
    expect(opened.close).toHaveBeenCalledTimes(1);
  });
});
