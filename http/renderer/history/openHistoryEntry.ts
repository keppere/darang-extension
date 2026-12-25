import { getHostCloudDocuments } from '@host/renderer/cloudDocuments';
import { hostDialogs } from '@host/renderer/uiState';
import type { HttpCollection, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import {
  areCollectionsEquivalent,
  COLLECTION_TYPE,
  parseCollection
} from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';
import type { HttpHistoryEntry } from '@ext/http/shared/history.types';
import { hasHiddenValues, historyTemplate } from '@ext/http/shared/historyTemplate';
import { signInOf } from '@ext/http/shared/signIn';
import { errorMessage } from '@shared/utils/errors';
import { getOpenCollection, useCollectionsStore } from '../collections/collections.store';
import { showInCollection } from '../collections/collectionTabs';
import { getCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { openScratch } from '../request/scratch';
import { sendRequest } from '../request/sendRequest';

/** The collection as it is on screen or, when no tab shows it, as it is stored. */
function readCollection(collectionId: string): HttpCollection | undefined {
  const open = getOpenCollection(collectionId);
  if (open) return open.collection;
  const document = getHostCloudDocuments().find(
    ({ id, type }) => id === collectionId && type === COLLECTION_TYPE
  );
  const parsed = document?.content ? parseCollection(document.content) : undefined;
  return parsed?.ok ? parsed.collection : undefined;
}

const isSameTemplate = (a: HttpRequestTemplate, b: HttpRequestTemplate): boolean =>
  areCollectionsEquivalent(
    { name: '', content: JSON.stringify(a) },
    { name: '', content: JSON.stringify(b) }
  );

function isUnchanged(
  collection: HttpCollection,
  requestId: string,
  { template, isBodyLeftOut }: HttpHistoryEntry
): boolean {
  const item = findRequest(collection, requestId);
  if (!item) return false;
  const now = historyTemplate({ ...item.request, auth: signInOf(collection, requestId) });
  return now.isBodyLeftOut === isBodyLeftOut && isSameTemplate(now.template, template);
}

/** Resolves once a tab loaded the collection, or could not. */
function whenOpened(collectionId: string): Promise<void> {
  const isSettled = () => {
    const { open, problems } = useCollectionsStore.getState();
    return collectionId in open || collectionId in problems;
  };
  if (isSettled()) return Promise.resolve();
  return new Promise(resolve => {
    const unsubscribe = useCollectionsStore.subscribe(() => {
      if (!isSettled()) return;
      unsubscribe();
      resolve();
    });
  });
}

/** The environment chosen for the collection now or, when that has none, the one it was sent with. */
function environmentFor({ collectionId, environmentId }: HttpHistoryEntry): string | undefined {
  const chosen =
    collectionId === undefined ? undefined : getCollectionView(collectionId).environmentId;
  const { environments } = useEnvironmentsStore.getState();
  return [chosen, environmentId].find(id => environments.some(({ id: known }) => known === id));
}

/** What an entry lacks, for the user to fill in before it can be sent. */
function gapsOf({ template, isBodyLeftOut }: HttpHistoryEntry): string | undefined {
  const gaps = [
    hasHiddenValues(template) &&
      'Passwords and keys typed into a request are not kept in the history. Enter them again where you see ••••.',
    isBodyLeftOut && 'Its body was too long to keep. Add it again.'
  ].filter(Boolean);
  return gaps.length === 0 ? undefined : gaps.join('\n');
}

async function open(id: string, shouldSend: boolean): Promise<void> {
  const entry = await httpApi.readHistory(id);
  if (!entry) throw new Error('It is no longer in the history.');
  const { collectionId, requestId, name, template } = entry;
  const collection = collectionId === undefined ? undefined : readCollection(collectionId);

  if (collection && collectionId && requestId && isUnchanged(collection, requestId, entry)) {
    showInCollection(collectionId, requestId);
    if (!shouldSend) return;
    await whenOpened(collectionId);
    await sendRequest({ collectionId, requestId });
    return;
  }

  const ref = openScratch({
    name: name || undefined,
    request: template,
    environmentId: environmentFor(entry),
    variables: collection?.variables
  });
  const gaps = gapsOf(entry);
  if (gaps !== undefined) {
    await hostDialogs.alert({ title: 'Something is missing in this request', message: gaps });
  } else if (shouldSend) {
    await sendRequest(ref);
  }
}

/**
 * Opens an earlier request: the one in its collection when nothing about it changed, else a copy in no collection. What
 * the history left out has to be entered before it is sent.
 */
export async function openHistoryEntry(
  id: string,
  { shouldSend = false }: { shouldSend?: boolean } = {}
): Promise<void> {
  try {
    await open(id, shouldSend);
  } catch (err) {
    await hostDialogs.alert({
      title: 'This request could not be opened',
      message: errorMessage(err)
    });
  }
}
