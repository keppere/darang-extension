import { expect, it, vi } from 'vitest';
import type { TunnelLease } from '@host/main/dbTunnels';
import type { TunnelRequest } from './engine/protocol';
import { createTunnelDesk } from './tunnelDesk';

const dial = (dialId: number): TunnelRequest => ({
  type: 'dial',
  dialId,
  route: { sshTunnel: { hostId: 'h1' } },
  target: { host: 'api.test', port: 80 }
});

it('gives back what it lent and what still opens when the process ends, and answers nobody then', async () => {
  const release = vi.fn(async () => undefined);
  const late = Promise.withResolvers<TunnelLease>();
  const lease = vi
    .fn<() => Promise<TunnelLease>>()
    .mockResolvedValueOnce({ socketPath: '/first', release })
    .mockReturnValueOnce(late.promise);
  const post = vi.fn();
  const desk = createTunnelDesk(
    { lease, nameOf: async () => 'bastion', log: { debug() {} } },
    post
  );
  desk.onRequest(dial(0));
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
  expect(post).toHaveBeenCalledWith({
    dialId: 0,
    tunnel: { socketPath: '/first', name: 'bastion' }
  });
  desk.onRequest(dial(1));
  await vi.waitFor(() => expect(lease).toHaveBeenCalledTimes(2));

  desk.closeAll();
  expect(release).toHaveBeenCalledTimes(1);
  late.resolve({ socketPath: '/second', release });
  await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(2));
  expect(post).toHaveBeenCalledOnce();
});

it('answers and lends nothing to a process that has ended', async () => {
  const explained = Promise.withResolvers<Error | undefined>();
  const lease = vi.fn(async () => ({ socketPath: '/s', release: () => explained.promise }));
  const post = vi.fn();
  const desk = createTunnelDesk(
    { lease, nameOf: async () => 'bastion', log: { debug() {} } },
    post
  );
  desk.onRequest(dial(0));
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
  desk.onRequest({ type: 'hang-up', dialId: 0, failure: { message: 'reset' } });

  desk.closeAll();
  explained.resolve(new Error('The host went away.'));
  desk.onRequest(dial(1));
  await new Promise(resolve => setImmediate(resolve));
  expect(post).toHaveBeenCalledOnce();
  expect(lease).toHaveBeenCalledOnce();
});
