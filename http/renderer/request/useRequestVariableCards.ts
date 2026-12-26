import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { isScratch, useCollectionsStore } from '../collections/collections.store';
import { showInCollection } from '../collections/collectionTabs';
import { editEnvironment } from '../environmentMenu';
import type { VariableCards } from './useVariableCard';
import { variableDetail, type VariablePlaces } from './variableDetails';

interface RequestVariables {
  collectionId: string;
  places: VariablePlaces;
  environment: Pick<HttpEnvironmentSummary, 'id' | 'name'> | undefined;
  /** Opens the section with the request's environment and its own values. */
  onShowEnvironment: () => void;
}

/** What the card of a variable says in a request, and where it leads. */
export function useRequestVariableCards({
  collectionId,
  places,
  environment,
  onShowEnvironment
}: RequestVariables): VariableCards {
  const collectionName = useCollectionsStore(s => s.open[collectionId]?.name);
  return {
    detailOf: name => variableDetail(name, places),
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
