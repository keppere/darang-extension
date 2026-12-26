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
import { hasHiddenValues, historyTemplate, historyValues } from '@ext/http/shared/historyTemplate';
import { signInOf } from '@ext/http/shared/signIn';
import { errorMessage } from '@shared/utils/errors';
import { getOpenCollection } from '../collections/collections.store';
import { whenLoaded } from '../collections/collectionSync';
import { showInCollection } from '../collections/collectionTabs';
import { currentItemEnvironment } from '../collections/itemEnvironments';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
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
  { template, isBodyLeftOut, values = [] }: HttpHistoryEntry
): boolean {
  const item = findRequest(collection, requestId);
  if (!item) return false;
  const now = historyTemplate({ ...item.request, auth: signInOf(collection, requestId) });
  const valuesNow = historyValues(item.environment?.values ?? []);
  return (
    now.isBodyLeftOut === isBodyLeftOut &&
    isSameTemplate(now.template, template) &&
    JSON.stringify(valuesNow) === JSON.stringify(values)
  );
}

/** The environment an entry was sent in, as long as it can be used. */
function usableEnvironment({ environmentId }: HttpHistoryEntry): string | undefined {
  const { environments } = useEnvironmentsStore.getState();
  return environments.find(({ id, problem }) => id === environmentId && !problem)?.id;
}

/** Why an entry would not go where its row says it went, if it were sent now. */
function environmentGap(
  { environmentId, requestId }: HttpHistoryEntry,
  collectionId?: string
): string | undefined {
  const { environments } = useEnvironmentsStore.getState();
  const sentIn =
    environmentId === undefined ? undefined : findEnvironment(environments, environmentId);
  if (environmentId !== undefined && !sentIn) {
    return 'The environment it was sent in is gone. Choose another one before you send it.';
  }
  if (sentIn?.problem) {
    return `Its environment “${sentIn.name}” cannot be used now. Choose another one before you send it.`;
  }
  if (collectionId === undefined) return undefined;
  const chosenId = currentItemEnvironment(collectionId, requestId).environmentId;
  const chosen = chosenId === undefined ? undefined : findEnvironment(environments, chosenId);
  if (chosen?.id === sentIn?.id) return undefined;
  const then = sentIn ? `in “${sentIn.name}”` : 'without an environment';
  const now = chosen ? `“${chosen.name}”` : 'no environment';
  return `It was sent ${then}, and it would now be sent with ${now}. Check the environment before you send it.`;
}

const isIncomplete = ({ template, values, isBodyLeftOut }: HttpHistoryEntry): boolean =>
  isBodyLeftOut || hasHiddenValues(template, values);

/** What an entry lacks, for the user to fill in before it can be sent. */
const gapsOf = ({ template, values, isBodyLeftOut }: HttpHistoryEntry): (string | false)[] => [
  hasHiddenValues(template, values) &&
    'Passwords and keys typed into a request are not kept in the history. Enter them again where you see ••••.',
  isBodyLeftOut &&
    'Its body was not kept: it was too long, or held a password or key that could not be masked. Add it again.'
];

/** Tells what stands in the way, if anything does. */
async function tellGaps(title: string, gaps: (string | false | undefined)[]): Promise<boolean> {
  const message = gaps.filter(Boolean).join('\n');
  if (message === '') return false;
  await hostDialogs.alert({ title, message });
  return true;
}

const NOT_SENT = 'This request was not sent';

async function open(id: string, shouldSend: boolean): Promise<void> {
  const entry = await httpApi.readHistory(id);
  if (!entry) throw new Error('It is no longer in the history.');
  // The window may not have its list yet.
  if (entry.environmentId !== undefined && usableEnvironment(entry) === undefined) {
    await useEnvironmentsStore.getState().load();
  }
  const { collectionId, requestId, name, template } = entry;
  const collection = collectionId === undefined ? undefined : readCollection(collectionId);

  if (collection && collectionId && requestId && isUnchanged(collection, requestId, entry)) {
    showInCollection(collectionId, requestId);
    if (!shouldSend) return;
    await whenLoaded(collectionId);
    const isStopped = await tellGaps(NOT_SENT, [
      isIncomplete(entry) &&
        'The history does not keep all of this request, so it may have changed since. Check it before you send it.',
      environmentGap(entry, collectionId)
    ]);
    if (!isStopped) await sendRequest({ collectionId, requestId });
    return;
  }

  const ref = openScratch({
    name: name || undefined,
    request: template,
    environmentId: usableEnvironment(entry),
    variables: collection?.variables,
    values: entry.values
  });
  const isStopped = await tellGaps(shouldSend ? NOT_SENT : 'Something is missing in this request', [
    ...gapsOf(entry),
    shouldSend && environmentGap(entry, collection && collectionId)
  ]);
  if (shouldSend && !isStopped) await sendRequest(ref);
}

/**
 * Opens an earlier request: the one in its collection when nothing about it changed, else a copy in no collection. It is
 * sent only if the history has all of it, and only in the environment its row shows.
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
