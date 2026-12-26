import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { findItem } from '@ext/http/shared/collectionEdits';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import {
  missingEnvironmentText,
  resolveItemEnvironment,
  type ItemEnvironment
} from '@ext/http/shared/itemEnvironment';
import type { HttpRunData, HttpRunOptions, HttpRunStart } from '@ext/http/shared/run/run.types';
import { countRequests, requestsInOrder, type PlannedRequest } from '@ext/http/shared/run/runPlan';
import { signInOf } from '@ext/http/shared/signIn';
import { getOpenCollection } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { isProduction } from '../request/confirmChange';
import {
  forgottenCredential,
  hasHeldCredentials,
  saveHeldCredentials
} from '../request/heldCredentials.store';
import { hasSameValues } from '../request/sendRequest';
import { getReplyLimit } from '../request/replyLimit.store';
import { ensureScriptsAllowed } from '../request/scripts/allowScripts';
import type { RunTabPayload } from './runTabs';

export interface RunChoice {
  /** Requests that are left out. One that is added to the collection later is in. */
  excludedIds: ReadonlySet<string>;
  options: HttpRunOptions;
  data?: HttpRunData;
}

const CHANGED = 'The collection was changed while the run was being started. Start it again.';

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
  outerId: string | undefined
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
  try {
    for (const id of held) await saveHeldCredentials(collectionId, id, outerId);
  } catch (err) {
    throw new Error(`A credential could not be saved in the environment: ${errorMessage(err)}`, {
      cause: err
    });
  }
  if (held.some(id => hasHeldCredentials(collectionId, id))) {
    throw new Error(CHANGED);
  }
}

/** A request with the environment it is sent with. */
interface ChosenRequest extends PlannedRequest {
  chosen: ItemEnvironment;
}

/** One line for each environment of a run, and how many of its requests go there. */
export function environmentLines(
  used: ReadonlyMap<string | undefined, readonly string[]>,
  iterations: number,
  environments: readonly HttpEnvironmentSummary[]
): string {
  return [...used]
    .map(([id, methods]) => {
      const environment = id === undefined ? undefined : findEnvironment(environments, id);
      const production = isProduction(environment) ? ' (production)' : '';
      const { total, changing } = countRequests(methods, iterations);
      const changes =
        changing === 0 ? '' : `, ${changing.toLocaleString('en')} of them can change data`;
      return `${environment?.name ?? 'No environment'}${production}: ${plural(total, 'request')}${changes}`;
    })
    .join('\n');
}

/** Lists every environment that the requests name, read anew where one is not the collection's. */
async function ensureAllListed(
  requests: readonly ChosenRequest[],
  outerId: string | undefined
): Promise<void> {
  const store = useEnvironmentsStore;
  const isListed = (id: string | undefined): boolean =>
    id === undefined || findEnvironment(store.getState().environments, id) !== undefined;
  const isKnown = ({ chosen: { environmentId } }: ChosenRequest): boolean =>
    environmentId === outerId && isListed(environmentId);
  if (!requests.every(isKnown)) await store.getState().load();
  const lost = requests.find(({ chosen }) => !isListed(chosen.environmentId));
  if (!lost) return;
  const { source } = lost.chosen;
  const name = source.kind === 'outer' ? '' : `${lost.item.name || 'Untitled'}: `;
  throw new Error(name + missingEnvironmentText(source));
}

/** The one question about production, whatever the methods are: many requests are a load of their own. */
async function confirmEnvironments(
  requests: readonly ChosenRequest[],
  outerId: string | undefined,
  iterations: number,
  { stopsAtFailure }: HttpRunOptions
): Promise<'yes' | 'no' | 'not-asked'> {
  const { environments } = useEnvironmentsStore.getState();
  const used = new Map<string | undefined, string[]>();
  for (const { item, chosen } of requests) {
    const methods = used.get(chosen.environmentId) ?? [];
    used.set(chosen.environmentId, [...methods, item.request.method]);
  }
  const outer = outerId === undefined ? undefined : findEnvironment(environments, outerId);
  const isOuterOnly = [...used.keys()].every(id => id === outerId);
  const hasProduction = environments.some(
    environment => used.has(environment.id) && isProduction(environment)
  );
  if (!hasProduction && (isOuterOnly || !isProduction(outer))) return 'not-asked';
  const counts = countRequests(
    requests.map(({ item }) => item.request.method),
    iterations
  );
  const upTo = stopsAtFailure ? 'up to ' : '';
  const isAgreed = await hostDialogs.confirm(
    isOuterOnly && outer
      ? {
          title: `Run on ${outer.name}?`,
          message: productionQuestion(outer.name, counts, stopsAtFailure),
          confirmText: 'Run',
          isDangerous: true
        }
      : {
          title: 'Run with these environments?',
          message: `Some requests or folders name their own environment${outer ? ` instead of ${outer.name}${isProduction(outer) ? ' (production)' : ''}` : ''}. This run sends ${upTo}${plural(counts.total, 'request')}:\n\n${environmentLines(used, iterations, environments)}`,
          confirmText: 'Run',
          isDangerous: true
        }
  );
  return isAgreed ? 'yes' : 'no';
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

/** What was agreed to. A value that was empty may have become the reference to the secret that was just saved. */
function isAsAgreed(agreed: ChosenRequest, now: ChosenRequest | undefined): boolean {
  if (!now) return false;
  const { item, chosen } = agreed;
  const scripts = now.item.scripts;
  return (
    now.item.id === item.id &&
    now.item.request.method === item.request.method &&
    scripts?.before?.text === item.scripts?.before?.text &&
    scripts?.after?.text === item.scripts?.after?.text &&
    now.chosen.environmentId === chosen.environmentId &&
    hasSameValues(chosen.values, now.chosen.values)
  );
}

/** What the whole run is said to use: the environment that all of it has in common, or else the collection's. */
function environmentOfRun(
  requests: readonly ChosenRequest[],
  outerId: string | undefined
): string | undefined {
  const used = new Set(requests.map(({ chosen }) => chosen.environmentId));
  if (used.size === 1) return [...used][0];
  return used.has(outerId) ? outerId : undefined;
}

/**
 * Everything a run needs, from the collection as it is on screen now. Where production is involved it asks once.
 * `undefined` when the user thought better of it.
 */
export async function prepareRun(
  { collectionId, folderId }: RunTabPayload,
  { excludedIds, options, data }: RunChoice
): Promise<HttpRunStart | undefined> {
  const { environmentId: outerId } = getCollectionView(collectionId);
  const collectionNow = (): HttpCollection => {
    const entry = getOpenCollection(collectionId);
    if (!entry) throw new Error('The collection is no longer open.');
    return entry.collection;
  };
  const choose = (collection: HttpCollection): ChosenRequest[] =>
    chosenRequests(collection, folderId, excludedIds).map(planned => ({
      ...planned,
      chosen: resolveItemEnvironment(collection, planned.item.id, outerId)
    }));
  const agreed = choose(collectionNow());
  await ensureAllListed(agreed, outerId);
  const iterations = data?.rowCount ?? options.iterations;
  const answer = await confirmEnvironments(agreed, outerId, iterations, options);
  if (answer === 'no') return undefined;
  if (answer === 'not-asked' && data?.isFromQuery) {
    const methods = agreed.map(({ item }) => item.request.method);
    if (!(await confirmQueryRows(data.rowCount, methods))) return undefined;
  }
  const scripted = agreed.map(({ item: { name, scripts } }) => ({ name, scripts }));
  if (!(await ensureScriptsAllowed(scripted, 'run'))) return undefined;
  await saveTypedCredentials(
    collectionId,
    agreed.map(({ item }) => item.id),
    outerId
  );

  const collection = collectionNow();
  // What was agreed to is what runs, whatever another device changed while the question was open.
  const now = choose(collection);
  if (
    now.length !== agreed.length ||
    !agreed.every((request, index) => isAsAgreed(request, now[index]))
  ) {
    throw new Error(CHANGED);
  }
  const { environments } = useEnvironmentsStore.getState();
  const nameOf = (id: string): string => findEnvironment(environments, id)?.name ?? '';
  const environmentId = environmentOfRun(now, outerId);
  return {
    collectionId,
    folderId,
    name: getOpenCollection(collectionId)?.name ?? '',
    folderName: folderId === undefined ? undefined : findItem(collection, folderId)?.name,
    environmentId,
    environmentName: environmentId === undefined ? undefined : nameOf(environmentId),
    collectionVariables: collection.variables,
    requests: now.map(({ item, path, chosen }) => ({
      id: item.id,
      name: item.name,
      path,
      request: { ...item.request, auth: signInOf(collection, item.id) },
      checks: item.checks,
      captures: item.captures,
      scripts: item.scripts,
      values: chosen.values,
      environment:
        chosen.environmentId === undefined || chosen.environmentId === environmentId
          ? undefined
          : { id: chosen.environmentId, name: nameOf(chosen.environmentId) }
    })),
    options,
    dataId: data?.dataId,
    maxBodyBytes: getReplyLimit()
  };
}
