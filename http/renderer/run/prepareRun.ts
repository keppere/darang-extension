import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findItem } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { HttpRunData, HttpRunOptions, HttpRunStart } from '@ext/http/shared/run/run.types';
import { countRequests, requestsInOrder } from '@ext/http/shared/run/runPlan';
import { signInOf } from '@ext/http/shared/signIn';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { ensureListed, isProduction } from '../request/confirmChange';
import { hasHeldCredentials, saveHeldCredentials } from '../request/heldCredentials.store';
import { getReplyLimit } from '../request/replyLimit.store';
import type { RunTabPayload } from './runTabs';

export interface RunChoice {
  /** Requests that are left out. One that is added to the collection later is in. */
  excludedIds: ReadonlySet<string>;
  options: HttpRunOptions;
  data?: HttpRunData;
}

const plural = (count: number, one: string): string =>
  `${count.toLocaleString('en')} ${one}${count === 1 ? '' : 's'}`;

/** What the user is told before a run on production. */
export function productionQuestion(
  name: string,
  { total, changing }: { total: number; changing: number },
  stopsAtFailure: boolean
): string {
  const upTo = stopsAtFailure ? 'up to ' : '';
  const effect =
    changing === 0
      ? 'None of them is of a kind that changes data.'
      : changing === total
        ? total === 1
          ? 'It can change data there.'
          : 'All of them can change data there.'
        : `${changing.toLocaleString('en')} of them can change data there.`;
  return `${name} is a production environment, and this run sends ${upTo}${plural(total, 'request')}. ${effect}`;
}

const chosenRequests = (
  collection: HttpCollection,
  folderId: string | undefined,
  excludedIds: ReadonlySet<string>
) => requestsInOrder(collection, folderId).filter(({ item }) => !excludedIds.has(item.id));

/** Credentials that were typed and are not saved are made secrets first, as before a single request. */
async function saveTypedCredentials(
  collectionId: string,
  requestIds: readonly string[],
  environmentId: string | undefined
): Promise<void> {
  const held = requestIds.filter(id => hasHeldCredentials(collectionId, id));
  if (held.length === 0) return;
  if (environmentId === undefined) {
    throw new Error(
      'Choose an environment first. The passwords, tokens or keys you typed are saved in it before the run.'
    );
  }
  try {
    for (const id of held) await saveHeldCredentials(collectionId, id, environmentId);
  } catch (err) {
    throw new Error(`A credential could not be saved in the environment: ${errorMessage(err)}`, {
      cause: err
    });
  }
  if (held.some(id => hasHeldCredentials(collectionId, id))) {
    throw new Error('The collection was changed while the run was being started. Start it again.');
  }
}

function confirmProduction(
  { name }: HttpEnvironmentSummary,
  methods: readonly string[],
  iterations: number,
  { stopsAtFailure }: HttpRunOptions
): Promise<boolean> {
  const counts = countRequests(methods, iterations);
  return hostDialogs.confirm({
    title: `Run on ${name}?`,
    message: productionQuestion(name, counts, stopsAtFailure),
    confirmText: 'Run',
    isDangerous: true
  });
}

/**
 * Everything a run needs, from the collection as it is on screen now. On production it asks once, whatever the methods
 * are: many requests are a load of their own. `undefined` when the user thought better of it.
 */
export async function prepareRun(
  { collectionId, folderId }: RunTabPayload,
  { excludedIds, options, data }: RunChoice
): Promise<HttpRunStart | undefined> {
  const { environmentId } = getCollectionView(collectionId);
  const collectionNow = (): HttpCollection => {
    const entry = getOpenCollection(collectionId);
    if (!entry) throw new Error('The collection is no longer open.');
    return entry.collection;
  };
  const requests = chosenRequests(collectionNow(), folderId, excludedIds);
  const ids = requests.map(({ item }) => item.id);
  let environment: HttpEnvironmentSummary | undefined;
  if (environmentId !== undefined) {
    await ensureListed({ environmentId });
    environment = findEnvironment(useEnvironmentsStore.getState().environments, environmentId);
  }
  if (environment && isProduction(environment)) {
    const methods = requests.map(({ item }) => item.request.method);
    const iterations = data?.rowCount ?? options.iterations;
    if (!(await confirmProduction(environment, methods, iterations, options))) return undefined;
  }
  await saveTypedCredentials(collectionId, ids, environmentId);

  const collection = collectionNow();
  const wanted = new Set(ids);
  // What was agreed to is what runs, whatever another device changed while the question was open.
  const now = chosenRequests(collection, folderId, excludedIds);
  const isSame =
    now.length === ids.length &&
    now.every(
      ({ item }, index) =>
        wanted.has(item.id) && item.request.method === requests[index].item.request.method
    );
  if (!isSame) {
    throw new Error('The collection was changed while the run was being started. Start it again.');
  }
  return {
    collectionId,
    folderId,
    name: getOpenCollection(collectionId)?.name ?? '',
    folderName: folderId === undefined ? undefined : findItem(collection, folderId)?.name,
    environmentId,
    environmentName: environment?.name,
    collectionVariables: collection.variables,
    requests: now.map(({ item, path }) => ({
      id: item.id,
      name: item.name,
      path,
      request: { ...item.request, auth: signInOf(collection, item.id) },
      checks: item.checks,
      captures: item.captures
    })),
    options,
    dataId: data?.dataId,
    maxBodyBytes: getReplyLimit()
  };
}
