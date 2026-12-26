import type { HttpCollection } from '@ext/http/shared/collection.types';
import { isScratch, useCollectionsStore } from '../collections/collections.store';
import { showInCollection } from '../collections/collectionTabs';
import { editEnvironment } from '../environmentMenu';
import { useHeldCredentials } from './heldCredentials.store';
import type { RequestRef } from './sends.store';
import type { VariableCards } from './useVariableCard';
import { variableDetail, type VariablePlaces } from './variableDetails';

interface RequestVariables extends Pick<VariablePlaces, 'environment' | 'captured' | 'values'> {
  requestRef: RequestRef;
  collection: HttpCollection;
  /** Opens the section with the request's environment and its own values. */
  onShowEnvironment: () => void;
}

/** What the card of a variable says in a request, and where it leads. */
export function useRequestVariableCards({
  requestRef: { collectionId, requestId },
  collection,
  environment,
  captured,
  values,
  onShowEnvironment
}: RequestVariables): VariableCards {
  const held = useHeldCredentials({ collectionId, itemId: requestId });
  const collectionName = useCollectionsStore(s => s.open[collectionId]?.name);
  return {
    detailOf: name =>
      variableDetail(name, {
        environment,
        collectionVariables: collection.variables,
        captured,
        values,
        held
      }),
    placeOf: ({ origin }) => {
      switch (origin) {
        case 'request':
          return 'this request';
        case 'environment':
          return environment?.name ?? 'the environment';
        case 'collection':
          return `collection ${collectionName ?? ''}`.trim();
        case 'reply':
          return 'captured';
        case 'built-in':
          return 'built in';
        case 'nowhere':
          return environment ? `add it to ${environment.name}` : 'choose an environment';
        default:
          return origin satisfies never;
      }
    },
    openerOf: ({ origin }) => {
      switch (origin) {
        case 'request':
          return onShowEnvironment;
        case 'environment':
        case 'nowhere':
          return environment ? () => void editEnvironment(environment.id) : onShowEnvironment;
        case 'collection':
          // One that is on this device only has no settings to show.
          return isScratch(collectionId) ? undefined : () => showInCollection(collectionId);
        case 'reply':
        case 'built-in':
          return undefined;
        default:
          return origin satisfies never;
      }
    }
  };
}
