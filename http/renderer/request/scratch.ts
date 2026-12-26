import { openTab } from '@host/renderer/tabs';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { parseCollection } from '@ext/http/shared/collectionDocument';
import { dropCollectionView } from '../collections/collectionViews.store';
import {
  forgetCollection,
  getOpenCollection,
  showCollection
} from '../collections/collections.store';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { dropHeldCredentials } from './heldCredentials.store';
import { dropSends } from './sends.store';

/*
 * Requests in no collection used to be kept on the device they were made on. They are moved into the default collection
 * when Darang starts (`single/moveOldRequests.ts`); one with a credential in it stays here until the user deals with it.
 */

const STORAGE_PREFIX = 'darang:http:request:';

/** Rejects a text the device's storage has no room for. */
export const storeScratch = (collectionId: string, text: string): void =>
  localStorage.setItem(STORAGE_PREFIX + collectionId, text);

export const storedScratchIds = (): string[] =>
  Object.keys(localStorage)
    .filter(key => key.startsWith(STORAGE_PREFIX))
    .map(key => key.slice(STORAGE_PREFIX.length))
    .sort();

/** The request, in the collection that stands around it, as it is on screen or stored. */
export function readScratch(collectionId: string): HttpCollection | undefined {
  const open = getOpenCollection(collectionId);
  if (open) return open.collection;
  const parsed = parseCollection(localStorage.getItem(STORAGE_PREFIX + collectionId) ?? '');
  return parsed.ok ? parsed.collection : undefined;
}

/** Brings back a request that a restored tab shows. */
export function loadScratch(collectionId: string): void {
  if (getOpenCollection(collectionId)) return;
  const collection = readScratch(collectionId);
  if (!collection) {
    forgetCollection(collectionId, 'This request was only kept on the device it was made on.');
    return;
  }
  const text = localStorage.getItem(STORAGE_PREFIX + collectionId) ?? '';
  showCollection(collectionId, {
    name: '',
    collection,
    saved: collection,
    baseText: text,
    stored: { updatedAt: '', content: text },
    replaced: []
  });
}

export function openScratchTab(collectionId: string, requestId: string, title: string): void {
  openTab(REQUEST_TAB, { collectionId, requestId }, { title });
}

/** For a request that was moved into a collection, or deleted. */
export function removeScratch(collectionId: string): void {
  forgetCollection(collectionId);
  dropCollectionView(collectionId);
  dropSends(collectionId);
  dropHeldCredentials(collectionId);
  localStorage.removeItem(STORAGE_PREFIX + collectionId);
}
