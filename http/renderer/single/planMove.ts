import type { HttpCollection, HttpRequestItem } from '@ext/http/shared/collection.types';
import { emptyCollection } from '@ext/http/shared/collectionDocument';
import { findRequest } from '@ext/http/shared/collectionEdits';
import { resolveItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { inheritsSignIn } from '@ext/http/shared/signIn';
import { placeRequest, valuesWithVariables } from '@ext/http/shared/singleRequests';
import { findPlacesOfSecrets } from '@ext/http/shared/transfer/exportedSecrets';
import { isScratch } from '../collections/collections.store';
import { getCollectionView } from '../collections/collectionViews.store';
import { readCollection } from '../collections/storedCollections';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { isProduction } from '../request/confirmChange';
import { readScratch } from '../request/scratch';
import type { RequestRef } from '../request/sends.store';
import { inheritedSignIn } from '../signIn/inheritedSignIn';

export interface MovePlan {
  /** The request as it goes into the other collection, with what it had from around it. */
  item: HttpRequestItem;
  /** What it would be sent with differently from there, for the user to agree to. */
  changes: string[];
  /** The environment it is sent in now, and the one it would be sent in from there. */
  sentIn: string | undefined;
  willBeSentIn: string | undefined;
}

/** Whether a move comes to the same as one that was agreed to. */
export const isSamePlan = (agreed: MovePlan, now: MovePlan): boolean =>
  agreed.sentIn === now.sentIn &&
  agreed.willBeSentIn === now.willBeSentIn &&
  agreed.changes.join('\n') === now.changes.join('\n');

const listed = (id: string | undefined) =>
  id === undefined ? undefined : findEnvironment(useEnvironmentsStore.getState().environments, id);

/** One that is not on this device could be. */
const mayBeProduction = (id: string | undefined): boolean => {
  if (id === undefined) return false;
  const environment = listed(id);
  return environment === undefined || isProduction(environment);
};

function environmentText(id: string | undefined): string {
  if (id === undefined) return 'no environment';
  const environment = listed(id);
  if (!environment) return 'an environment that is not on this device';
  return isProduction(environment)
    ? `${environment.name}, a production environment`
    : environment.name;
}

const sourceOf = (collectionId: string): HttpCollection | undefined =>
  isScratch(collectionId) ? readScratch(collectionId) : readCollection(collectionId);

/**
 * What moving a request into another collection comes to, or into a new one without `collectionId`; `undefined` when the
 * request is gone. The environments have to be loaded.
 */
export function planMove(from: RequestRef, collectionId?: string): MovePlan | undefined {
  const source = sourceOf(from.collectionId);
  const found = source && findRequest(source, from.requestId);
  if (!found) return undefined;
  const changes: string[] = [];

  const chosenHere = getCollectionView(from.collectionId).environmentId;
  const chosenThere =
    collectionId === undefined ? undefined : getCollectionView(collectionId).environmentId;
  const sentIn = resolveItemEnvironment(source, found.id, chosenHere).environmentId;
  const ownId = found.environment?.environmentId;
  // One that was kept on this device had its environment to itself.
  const keepsIt = ownId !== undefined || chosenThere === undefined || isScratch(from.collectionId);
  const willBeSentIn = (keepsIt ? sentIn : undefined) ?? chosenThere;
  if (willBeSentIn !== sentIn && [sentIn, willBeSentIn].some(mayBeProduction)) {
    changes.push(
      `It is sent in ${environmentText(sentIn)} now. There it will be sent in ${environmentText(willBeSentIn)}.`
    );
  }

  const surroundings = listed(willBeSentIn);
  const credentials = new Map(
    findPlacesOfSecrets({ ...source, items: [] }).map(({ key, label }) => [key, label])
  );
  const values = valuesWithVariables(found, source.variables, surroundings);
  const leftOut = values.flatMap(({ id }) => credentials.get(`variable:${id}`) ?? []);
  if (leftOut.length > 0) {
    changes.push(
      `${leftOut.join(', ')}: this holds a password or key as plain text and does not come along. Make it a secret of an environment to go on using it.`
    );
  }
  const kept = values.filter(({ id }) => !credentials.has(`variable:${id}`));
  const item: HttpRequestItem = {
    ...found,
    environment: {
      ...found.environment,
      ...(keepsIt && sentIn !== undefined && { environmentId: sentIn }),
      values: kept
    }
  };

  if (
    willBeSentIn !== undefined &&
    !surroundings &&
    kept.length > (found.environment?.values?.length ?? 0)
  ) {
    changes.push(
      'Its environment is not on this device. The variables of its collection come along as values of the request, and win over those of the environment.'
    );
  }

  const target = collectionId === undefined ? emptyCollection() : readCollection(collectionId);
  if (target && inheritsSignIn(found.request.auth)) {
    const before = inheritedSignIn(source, found.id, listed(sentIn));
    const after = inheritedSignIn(placeRequest(target, found), found.id, surroundings);
    const auths = [before.auth, after.auth].map(auth => JSON.stringify(auth ?? { kind: 'none' }));
    if (auths[0] !== auths[1]) {
      changes.push(`Its sign-in changes. Now: “${before.label}”. There: “${after.label}”.`);
    }
  }
  return { item, changes, sentIn, willBeSentIn };
}
