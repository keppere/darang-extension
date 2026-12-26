import type {
  HttpCollection,
  HttpDocs,
  HttpField,
  HttpRequestItem,
  HttpRequestTemplate,
  HttpVariable
} from './collection.types';
import { emptyCollection } from './collectionDocument';
import { addRequest, editRequestItem, emptyLists, findRequest, freeName } from './collectionEdits';
import { addExamples } from './examples';
import { holdsSomething } from './requestContent';
import { scriptTextsOf } from './scripts/scriptTexts';

/** The name of the collection for requests that are made in none, and of its section. */
export const DEFAULT_COLLECTION_NAME = 'API Client';
export const NEW_REQUEST_NAME = 'New request';

export const emptyDefaultCollection = (): HttpCollection => ({
  ...emptyCollection(),
  isDefault: true
});

export interface NewRequest {
  name?: string;
  request?: Partial<HttpRequestTemplate>;
  /** Of its own, so that it does not depend on what is chosen for the collection it goes to. */
  environmentId?: string;
  values?: HttpField[];
  docs?: HttpDocs;
}

export const newRequestItem = (
  id: string,
  { name = NEW_REQUEST_NAME, request, environmentId, values = [], docs }: NewRequest = {}
): HttpRequestItem => ({
  kind: 'request',
  id,
  name,
  request: { method: 'GET', url: '', params: [], headers: [], ...request },
  ...emptyLists(),
  environment: { ...(environmentId !== undefined && { environmentId }), values },
  ...(docs && { docs })
});

/**
 * Puts a request at the top level of a collection, with everything it has and under its own id: the files picked for it
 * are remembered by that. One that is there already stays as it is, since a move that was interrupted is done again.
 * Throws when the collection has no room for its examples.
 */
export function placeRequest(collection: HttpCollection, item: HttpRequestItem): HttpCollection {
  if (findRequest(collection, item.id)) return collection;
  const name = freeName(collection, undefined, item.name);
  const added = editRequestItem(
    addRequest(collection, { id: item.id, name }),
    item.id,
    ({ parentId }) => ({ ...emptyLists(), ...item, parentId, name, examples: [] })
  );
  return addExamples(added, item.id, item.examples ?? []);
}

/**
 * A request's values once it leaves a collection whose variables it was sent with. A variable that the environment or a
 * reply gave another value stays behind: the request's own value would now come before theirs, and could change the server.
 */
export function valuesWithVariables(
  { environment, captures = [] }: Pick<HttpRequestItem, 'environment' | 'captures'>,
  variables: readonly HttpVariable[],
  sentIn:
    | {
        baseUrl: string;
        variables: readonly Pick<HttpVariable, 'name' | 'enabled'>[];
        secrets: readonly { name: string }[];
      }
    | undefined
): HttpField[] {
  const own = environment?.values ?? [];
  const taken = new Set(
    [
      ...[...own, ...(sentIn?.variables ?? [])].filter(({ enabled }) => enabled !== false),
      ...(sentIn?.secrets ?? [])
    ].map(({ name }) => name.trim())
  );
  for (const capture of captures) {
    if (capture.kind !== 'unsupported' && capture.enabled !== false) {
      taken.add(capture.variable.trim());
    }
  }
  if (sentIn?.baseUrl.trim()) taken.add('baseUrl');
  return [...own, ...variables.filter(({ name }) => !taken.has(name.trim()))];
}

/** Whether the user put anything into a request, or gave it a name. */
export function isFilledIn(item: HttpRequestItem): boolean {
  const { name, request, docs, checks = [], captures = [], scripts, examples = [] } = item;
  const { environmentId, values = [] } = item.environment ?? {};
  const lists = [checks, captures, scriptTextsOf(scripts), examples, values];
  return (
    holdsSomething(request) ||
    Boolean(docs) ||
    lists.some(({ length }) => length > 0) ||
    environmentId !== undefined ||
    !/^New request( \d+)?$/.test(name)
  );
}
