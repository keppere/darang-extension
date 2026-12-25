import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { app } from 'electron';
import type { MainContext } from '@host/main/lifecycle';
import { bestEffortSync } from '@shared/utils/async';
import { createEngineClient, type EngineClient } from './engineClient';
import { savedConnectionName } from './environmentStore';
import { createTunnelDesk } from './tunnelDesk';

/** The engine in its own process. Bodies are kept in the app's own folder, which other accounts cannot reach. */
export function createMainEngine({
  workers,
  tunnels,
  log
}: Pick<MainContext, 'workers' | 'tunnels' | 'log'>): EngineClient {
  const root = join(app.getPath('userData'), 'http-replies');
  const removeFolder = (folder: string) =>
    void bestEffortSync(
      () => rmSync(folder, { recursive: true, force: true }),
      'remove replies',
      log
    );
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // What the last run left behind, when it did not end cleanly.
  for (const name of readdirSync(root)) removeFolder(join(root, name));
  return createEngineClient({
    fork: () => workers.fork('http-worker'),
    newBodyFolder: () => join(root, randomUUID()),
    removeFolder,
    openDesk: post =>
      createTunnelDesk({ lease: tunnels.lease, nameOf: savedConnectionName, log }, post),
    log
  });
}
