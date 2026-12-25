import type { HttpCollection, HttpItem, HttpRequestItem } from '../collection.types';
import { capturedNames, itemsByParent } from '../collectionEdits';
import { isReferenceable } from '../environmentRules';
import type { HttpEnvironmentSummary } from '../environmentSummary';
import { baseUrlNames } from '../variables';
import { canChangeData } from '../production';

export interface PlannedRequest {
  item: HttpRequestItem;
  /** The names of the folders it is in, from the outside in. With a `folderId`, from that folder's content on. */
  path: string[];
}

function allInOrder(collection: HttpCollection, folderId?: string): PlannedRequest[] {
  const byParent = itemsByParent(collection.items);
  const found: PlannedRequest[] = [];
  const pending: { item: HttpItem; path: string[] }[] = [];
  // Two devices that move folders into each other can make a ring of them.
  const entered = new Set<string | undefined>();
  const add = (parentId: string | undefined, path: string[]): void => {
    if (entered.has(parentId)) return;
    entered.add(parentId);
    for (const item of [...(byParent.get(parentId) ?? [])].reverse()) pending.push({ item, path });
  };
  add(folderId, []);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { item, path } = next;
    if (item.kind === 'request') found.push({ item, path });
    else add(item.id, [...path, item.name]);
  }
  return found;
}

/** The requests of a folder, or of the whole collection, in the order of the tree. Nobody is there to talk over a WebSocket. */
export const requestsInOrder = (collection: HttpCollection, folderId?: string): PlannedRequest[] =>
  allInOrder(collection, folderId).filter(({ item }) => !item.request.socket);

/** How many requests a run of that folder or collection leaves out, because they open a WebSocket. */
export const countSockets = (collection: HttpCollection, folderId?: string): number =>
  allInOrder(collection, folderId).filter(({ item }) => item.request.socket).length;

/** What a run sends at most, and how much of that can change something. */
export function countRequests(
  methods: readonly string[],
  iterations: number
): { total: number; changing: number } {
  return {
    total: methods.length * iterations,
    changing: methods.filter(canChangeData).length * iterations
  };
}

/** What to know about columns before a run: which are not used, and which do more than fill in a value. */
export function columnNotes(
  columns: readonly string[],
  environment: Pick<HttpEnvironmentSummary, 'baseUrl' | 'variables' | 'secrets'> | undefined,
  collection: HttpCollection
): string[] {
  const secrets = new Set(environment?.secrets.map(({ name }) => name.trim()));
  const ofBaseUrl = baseUrlNames({ environment, collection });
  const captured = new Set(capturedNames(collection));
  return columns.flatMap(column => {
    if (column === 'baseUrl') {
      return ['The column baseUrl is not used: only the environment says where requests go.'];
    }
    if (secrets.has(column)) {
      return [`The column ${column} is not used: {{${column}}} is a secret of the environment.`];
    }
    if (ofBaseUrl.has(column)) {
      return [`{{${column}}} is a part of the base URL, so each row changes where requests go.`];
    }
    if (!isReferenceable(column)) return [`The column ${column} has no name a request can use.`];
    if (captured.has(column)) {
      return [`{{${column}}} is the column of the file, not the value captured from a reply.`];
    }
    return [];
  });
}
