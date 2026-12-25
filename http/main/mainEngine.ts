import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import type { MainContext } from '@host/main/lifecycle';
import { bestEffortSync } from '@shared/utils/async';
import { createEngineClient, type EngineClient, type EngineClientDeps } from './engineClient';
import { savedConnectionName } from './environmentStore';
import { createTunnelDesk } from './tunnelDesk';

/** The engine in its own process. Bodies are kept in the app's own folder, which other accounts cannot reach. */
export function createMainEngine({
  workers,
  tunnels,
  log,
  onLive
}: Pick<MainContext, 'workers' | 'tunnels' | 'log'> &
  Pick<EngineClientDeps, 'onLive'>): EngineClient {
  const root = join(app.getPath('userData'), 'http-replies');
  const remove = (path: string) =>
    void bestEffortSync(
      // Windows keeps the files of a process that was just killed for a moment.
      () => rmSync(path, { recursive: true, force: true, maxRetries: 5 }),
      'remove replies',
      log
    );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // What the last run left behind, when it did not end cleanly.
  for (const name of readdirSync(root)) remove(join(root, name));
  return createEngineClient({
    fork: () => workers.fork('http-worker'),
    newBodyFolder: () => join(root, randomUUID()),
    remove,
    openDesk: post =>
      createTunnelDesk({ lease: tunnels.lease, nameOf: savedConnectionName, log }, post),
    onLive,
    log
  });
}
