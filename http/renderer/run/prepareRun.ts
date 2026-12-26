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
import {
  forgottenCredential,
  hasHeldCredentials,
  saveHeldCredentials
} from '../request/heldCredentials.store';
import { getReplyLimit } from '../request/replyLimit.store';
import { ensureScriptsAllowed } from '../request/scripts/allowScripts';
import type { RunTabPayload } from './runTabs';

export interface RunChoice {
  /** Requests that are left out. One that is added to the collection later is in. */
  excludedIds: ReadonlySet<string>;
  options: HttpRunOptions;
  data?: HttpRunData;
}

const plural = (count: number, one: string): string =>
  `${count.toLocaleString('en')} ${one}${count === 1 ? '' : 's'}`;

interface RunCounts {
  total: number;
  changing: number;
}

const effectText = ({ total, changing }: RunCounts): string =>
  changing === 0
    ? 'None of them is of a kind that changes data.'
    : changing === total
      ? total === 1
        ? 'It can change data there.'
        : 'All of them can change data there.'
      : `${changing.toLocaleString('en')} of them can change data there.`;

/** What the user is told before a run on production. */
export function productionQuestion(
  name: string,
  counts: RunCounts,
  stopsAtFailure: boolean
): string {
  const upTo = stopsAtFailure ? 'up to ' : '';
  return `${name} is a production environment, and this run sends ${upTo}${plural(counts.total, 'request')}. ${effectText(counts)}`;
}

/** What the user is told before a run whose rows a query found. */
export const queryQuestion = (rowCount: number, counts: RunCounts): string =>
  `The query found ${plural(rowCount, 'row')}, so this run sends up to ${plural(counts.total, 'request')}. ${effectText(counts)}`;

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
  for (const id of requestIds) {
    const forgotten = forgottenCredential(collectionId, id);
    if (forgotten === undefined) continue;
    const collection = getOpenCollection(collectionId)?.collection;
    const name = collection && findItem(collection, id)?.name;
    throw new Error(`${name || 'Untitled'}: ${forgotten}`);
  }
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

/** Nobody typed how many rows there are, so many changes may come as a surprise. */
async function confirmQueryRows(rowCount: number, methods: readonly string[]): Promise<boolean> {
  const counts = countRequests(methods, rowCount);
  if (counts.changing === 0) return true;
  return hostDialogs.confirm({
    title: `Run for ${plural(rowCount, 'row')}?`,
    message: queryQuestion(rowCount, counts),
    confirmText: 'Run'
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
  const methods = requests.map(({ item }) => item.request.method);
  if (environment && isProduction(environment)) {
    const iterations = data?.rowCount ?? options.iterations;
    if (!(await confirmProduction(environment, methods, iterations, options))) return undefined;
  } else if (data?.isFromQuery) {
    if (!(await confirmQueryRows(data.rowCount, methods))) return undefined;
  }
  const scripted = requests.map(({ item: { name, scripts } }) => ({ name, scripts }));
  if (!(await ensureScriptsAllowed(scripted, 'run'))) return undefined;
  await saveTypedCredentials(collectionId, ids, environmentId);

  const collection = collectionNow();
  // What was agreed to is what runs, whatever another device changed while the question was open.
  const now = chosenRequests(collection, folderId, excludedIds);
  const isSame =
    now.length === ids.length &&
    now.every(
      ({ item }, index) =>
        item.id === ids[index] &&
        item.request.method === requests[index].item.request.method &&
        item.scripts?.before?.text === requests[index].item.scripts?.before?.text &&
        item.scripts?.after?.text === requests[index].item.scripts?.after?.text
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
      captures: item.captures,
      scripts: item.scripts
    })),
    options,
    dataId: data?.dataId,
    maxBodyBytes: getReplyLimit()
  };
}
