import { loadCloudDocuments } from '@host/renderer/cloudDocuments';
import { closeTabs, listTabs } from '@host/renderer/tabs';
import { log as rootLog } from '@host/renderer/log';
import { errorMessage } from '@shared/utils/errors';
import type { HttpRequestItem } from '@ext/http/shared/collection.types';
import { isFilledIn } from '@ext/http/shared/singleRequests';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { readScratch, removeScratch, storedScratchIds } from '../request/scratch';
import { ensureDefaultCollection } from './defaultCollection';
import { moveRequest, secretsInScratch } from './moveRequest';
import { planMove } from './planMove';

const log = rootLog.child('http-old-requests');

/** The one request that is kept in `collectionId`, if it can be read. */
export const scratchRequest = (collectionId: string): HttpRequestItem | undefined =>
  readScratch(collectionId)?.items.find(item => item.kind === 'request');

const isInTab = (collectionId: string): boolean =>
  listTabs(REQUEST_TAB).some(({ payload }) => payload.collectionId === collectionId);

/** Which variables come along depends on what the environment defines, so that one has to be known. */
function isEnvironmentKnown(collectionId: string, item: HttpRequestItem): boolean {
  const id = item.environment?.environmentId ?? getCollectionView(collectionId).environmentId;
  const { environments, hasLoaded } = useEnvironmentsStore.getState();
  return id === undefined || hasLoaded || findEnvironment(environments, id) !== undefined;
}

async function moveOne(collectionId: string): Promise<void> {
  const item = scratchRequest(collectionId);
  // What cannot be read stays as it is: a later version may have written it.
  if (!item) return;
  if (!isFilledIn(item) && !isInTab(collectionId)) {
    removeScratch(collectionId);
    return;
  }
  if (secretsInScratch(collectionId).length > 0 || !isEnvironmentKnown(collectionId, item)) return;
  const from = { collectionId, requestId: item.id };
  const target = await ensureDefaultCollection();
  // The user has not asked for this move, so one that would change what is sent waits for them.
  if (planMove(from, target)?.changes.length === 0) await moveRequest(from, target);
}

async function moveAll(): Promise<void> {
  const ids = storedScratchIds();
  if (ids.length === 0) return;
  if (!useEnvironmentsStore.getState().hasLoaded) await useEnvironmentsStore.getState().load();
  for (const id of ids) {
    try {
      await moveOne(id);
    } catch (err) {
      // It is still where it was, and is tried again at the next start.
      log.warn('A request kept on this device could not be moved', { reason: errorMessage(err) });
    }
  }
}

let running: Promise<void> | undefined;

/** Moves the requests that were kept on this device only into the default collection. Safe to do again at any time. */
export function moveOldRequests(): Promise<void> {
  running ??= moveAll().finally(() => {
    running = undefined;
  });
  return running;
}

export async function deleteOldRequest(collectionId: string): Promise<void> {
  removeScratch(collectionId);
  const tabs = listTabs(REQUEST_TAB).filter(({ payload }) => payload.collectionId === collectionId);
  await closeTabs(tabs.map(({ tabId }) => tabId));
  // Home draws what is kept on this device with the documents, and follows only those.
  await loadCloudDocuments();
}
