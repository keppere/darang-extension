import { openTab } from '@host/renderer/tabs';
import type {
  HttpField,
  HttpRequestTemplate,
  HttpVariable
} from '@ext/http/shared/collection.types';
import {
  emptyCollection,
  parseCollection,
  serializeCollection
} from '@ext/http/shared/collectionDocument';
import { addRequest, editDocs, editRequest, editValues } from '@ext/http/shared/collectionEdits';
import { holdsSomething } from '@ext/http/shared/requestContent';
import { scriptTextsOf } from '@ext/http/shared/scripts/scriptTexts';
import { errorMessage } from '@shared/utils/errors';
import { chooseEnvironment, dropCollectionView } from '../collections/collectionViews.store';
import {
  forgetCollection,
  getOpenCollection,
  isScratch,
  newScratchId,
  patchCollection,
  showCollection
} from '../collections/collections.store';
import { REQUEST_TAB } from '../collections/collectionTabs';
import { dropHeldCredentials } from './heldCredentials.store';
import { dropSends, type RequestRef } from './sends.store';

const STORAGE_PREFIX = 'darang:http:request:';

/** Rejects a text the device's storage has no room for. */
export const storeScratch = (collectionId: string, text: string): void =>
  localStorage.setItem(STORAGE_PREFIX + collectionId, text);

function show(collectionId: string, text: string): boolean {
  const parsed = parseCollection(text);
  if (!parsed.ok) return false;
  showCollection(collectionId, {
    name: '',
    collection: parsed.collection,
    saved: parsed.collection,
    baseText: text,
    stored: { updatedAt: '', content: text },
    replaced: []
  });
  return true;
}

/** Brings back a request that a restored tab shows. */
export function loadScratch(collectionId: string): void {
  if (getOpenCollection(collectionId)) return;
  const text = localStorage.getItem(STORAGE_PREFIX + collectionId);
  if (text === null || !show(collectionId, text)) {
    forgetCollection(collectionId, 'This request was only kept on the device it was made on.');
  }
}

/** Opens a request that is in no collection, in a tab of its own. */
export function openScratch({
  name = 'New request',
  request,
  environmentId,
  variables,
  values,
  notes
}: {
  name?: string;
  request?: Partial<HttpRequestTemplate>;
  environmentId?: string;
  /** Of the collection it was made in. */
  variables?: HttpVariable[];
  /** Of its own. */
  values?: HttpField[];
  /** In Markdown. */
  notes?: string;
} = {}): RequestRef {
  const collectionId = newScratchId();
  const requestId = crypto.randomUUID();
  const blankCollection = emptyCollection();
  const requested = editDocs(
    editRequest(
      addRequest(
        { ...blankCollection, variables: variables ?? blankCollection.variables },
        { id: requestId, name }
      ),
      requestId,
      blank => ({ ...blank, ...request })
    ),
    requestId,
    notes ? { markdown: notes } : undefined
  );
  const collection = values ? editValues(requested, requestId, values) : requested;
  const text = serializeCollection(collection);
  let saveError: string | undefined;
  try {
    storeScratch(collectionId, text);
  } catch (err) {
    saveError = errorMessage(err);
  }
  if (environmentId !== undefined) chooseEnvironment(collectionId, environmentId);
  show(collectionId, text);
  if (saveError !== undefined) patchCollection(collectionId, { saveError });
  openTab(REQUEST_TAB, { collectionId, requestId }, { title: name });
  return { collectionId, requestId };
}

/** For a request that was saved into a collection, or whose tab was closed. */
export function removeScratch(collectionId: string): void {
  forgetCollection(collectionId);
  dropCollectionView(collectionId);
  dropSends(collectionId);
  dropHeldCredentials(collectionId);
  localStorage.removeItem(STORAGE_PREFIX + collectionId);
}

/** Whether closing its tab would lose something. */
export function isScratchWorthKeeping(collectionId: string): boolean {
  const item = isScratch(collectionId)
    ? getOpenCollection(collectionId)?.collection.items[0]
    : undefined;
  if (item?.kind !== 'request') return false;
  const { request, docs, checks = [], captures = [], scripts, examples = [], environment } = item;
  return (
    holdsSomething(request) ||
    Boolean(docs) ||
    checks.length + captures.length + scriptTextsOf(scripts).length + examples.length > 0 ||
    environment?.environmentId !== undefined ||
    (environment?.values ?? []).length > 0
  );
}
