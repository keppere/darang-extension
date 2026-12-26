import { randomUUID } from 'node:crypto';
import { BrowserWindow, dialog, type OpenDialogOptions, type WebContents } from 'electron';
import type { ExtensionIpc } from '@host/main/ipc';
import type {} from '@ext/http/shared/ipc';
import type { FolderPlanRequest } from '@ext/http/shared/folder/folder.types';
import type { EngineClient } from '../engineClient';
import { FolderLinks, type StoredLink } from './folderLinks';

async function askForFolder(sender: WebContents): Promise<string | undefined> {
  const window = BrowserWindow.fromWebContents(sender);
  const options: OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] };
  const { canceled, filePaths } = await (window
    ? dialog.showOpenDialog(window, options)
    : dialog.showOpenDialog(options));
  return canceled ? undefined : filePaths[0];
}

/**
 * Collections in folders of files. A folder comes from the system's dialog, or from a link that was made with one: the
 * window names it by an id, and a path it sends is never used.
 */
export function registerFolderHandlers(
  { handle }: ExtensionIpc,
  engine: Pick<EngineClient, 'call'>
): void {
  const picks = new Map<string, string>();
  /** Where the changes the window last looked at would go. */
  let shown: { planId: string; path: string; collectionId?: string } | undefined;

  function pickedPath(pickId: string): string {
    const path = picks.get(pickId);
    if (path === undefined) throw new Error('Choose the folder again.');
    return path;
  }

  function folderOf(source: FolderPlanRequest['source']): StoredLink {
    if ('pickId' in source) return { path: pickedPath(source.pickId) };
    const link = FolderLinks.find(source.collectionId);
    if (!link) throw new Error('This collection is not connected to a folder on this device.');
    return link;
  }

  function shownPlan(planId: string) {
    if (shown?.planId === planId) return shown;
    throw new Error('These changes are out of date. Look at them again.');
  }

  async function remember(planId: string, path: string, collectionId: string): Promise<void> {
    FolderLinks.save(collectionId, { path, base: await engine.call('folder-settled', { planId }) });
  }

  handle('http:folder-links', async () => FolderLinks.list());
  handle('http:folder-pick', async (_request, event) => {
    const path = await askForFolder(event.sender);
    if (path === undefined) return undefined;
    const found = await engine.call('folder-inspect', { root: path });
    const pickId = randomUUID();
    picks.set(pickId, path);
    return { pickId, path, ...found };
  });
  handle('http:folder-connect', async ({ pickId, collectionId }) => {
    const path = pickedPath(pickId);
    FolderLinks.save(collectionId, { path });
    return { collectionId, path };
  });
  handle('http:folder-disconnect', async ({ collectionId }) => {
    if (shown?.collectionId === collectionId) shown = undefined;
    FolderLinks.remove(collectionId);
  });

  handle('http:folder-plan', async ({ direction, source, collection, choices }) => {
    const { path, base } = folderOf(source);
    const planId = randomUUID();
    const plan = await engine.call('folder-plan', {
      planId,
      root: path,
      direction,
      base,
      collection,
      choices
    });
    if (plan.kind === 'problems') return plan;
    const collectionId = 'collectionId' in source ? source.collectionId : undefined;
    // Reading a folder takes a while, and the user can disconnect it meanwhile.
    if (collectionId !== undefined && FolderLinks.find(collectionId)?.path !== path) {
      throw new Error('This collection is not connected to that folder any more.');
    }
    shown = { planId, path, collectionId };
    // There is nothing to do: one side has all that the other has, and both are to be compared with that from now on.
    if (collectionId !== undefined && plan.changeCount === 0 && plan.conflicts.length === 0) {
      await remember(planId, path, collectionId);
    }
    return plan;
  });
  handle('http:folder-write', async ({ planId, acceptedSecrets }) => {
    const { path, collectionId } = shownPlan(planId);
    if (collectionId === undefined) throw new Error('This folder is not connected.');
    await engine.call('folder-write', { planId, acceptedSecrets });
    await remember(planId, path, collectionId);
  });
  handle('http:folder-take', ({ planId }) => engine.call('folder-take', { planId }));
  handle('http:folder-taken', async ({ planId, collectionId }) => {
    const plan = shownPlan(planId);
    if (plan.collectionId !== undefined && plan.collectionId !== collectionId) {
      throw new Error('These changes are for another collection.');
    }
    await remember(planId, plan.path, collectionId);
  });
}
