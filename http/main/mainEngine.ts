import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { app } from 'electron';
import type { MainContext } from '@host/main/lifecycle';
import { bestEffort } from '@shared/utils/async';
import { createEngineClient, type EngineClient } from './engineClient';

/** The engine in its own process. Bodies are kept in the app's own folder, which other accounts cannot reach. */
export function createMainEngine({
  workers,
  log
}: Pick<MainContext, 'workers' | 'log'>): EngineClient {
  const root = join(app.getPath('userData'), 'http-replies');
  const removeFolder = (folder: string) =>
    void bestEffort(rm(folder, { recursive: true, force: true }), 'remove kept replies', log);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  // What the last run left behind, when it did not end cleanly.
  for (const name of readdirSync(root)) removeFolder(join(root, name));
  return createEngineClient({
    fork: () => workers.fork('http-worker'),
    newBodyFolder: () => join(root, randomUUID()),
    removeFolder,
    log
  });
}
