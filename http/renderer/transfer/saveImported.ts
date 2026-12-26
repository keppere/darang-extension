import {
  createCloudDocumentRecord,
  openHostCloudDocumentTab,
  upsertCloudDocument
} from '@host/renderer/cloudDocuments';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';
import { capturedNames, editRequest, findRequest } from '@ext/http/shared/collectionEdits';
import { valueNames } from '@ext/http/shared/itemEnvironment';
import type { ImportPreview } from '@ext/http/shared/transfer/import.types';
import { chooseEnvironment, getCollectionView } from '../collections/collectionViews.store';
import { editCollection, getOpenCollection, isScratch } from '../collections/collections.store';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { addRequestTo, openNewRequest } from '../single/newRequest';
import { readCollection } from '../collections/storedCollections';
import type { RequestRef } from '../request/sends.store';
import {
  needsEnvironment,
  NO_COLLECTION,
  type ImportContext,
  type ImportForm,
  type ImportSteps
} from './importPlan';

/** The environment an import starts with: the one it was opened from, or the collection's. Not one that cannot be changed. */
export function startEnvironmentOf(context: ImportContext): string | undefined {
  const { environmentId, collectionId = context.ref?.collectionId } = context;
  const id =
    environmentId ??
    (collectionId === undefined ? undefined : getCollectionView(collectionId).environmentId);
  if (id === undefined) return undefined;
  const environment = findEnvironment(useEnvironmentsStore.getState().environments, id);
  return environment && !environment.problem ? id : undefined;
}

const targetCollection = ({ ref }: ImportContext, form: ImportForm): string =>
  ref?.collectionId ?? form.collectionId;

/** The variables of the collection a request goes to, and the values its requests have of their own. A secret of the same name would come before them everywhere. */
export function reservedNamesIn(context: ImportContext, form: ImportForm): string[] {
  const collectionId = targetCollection(context, form);
  if (collectionId === NO_COLLECTION) return [];
  const collection = readCollection(collectionId);
  if (!collection) return [];
  return [
    ...collection.variables.map(({ name }) => name.trim()),
    ...capturedNames(collection),
    ...valueNames(collection)
  ];
}

/** A collection that has an environment keeps it: its other requests are sent with it. */
function chooseWhereNone(collectionId: string, environmentId: string | undefined): void {
  if (environmentId === undefined) return;
  if (getCollectionView(collectionId).environmentId === undefined) {
    chooseEnvironment(collectionId, environmentId);
  }
}

/** Puts a request in the place of another, which keeps its name. */
export function fillRequest(
  { collectionId, requestId }: RequestRef,
  request: HttpRequestTemplate,
  environmentId?: string
): void {
  const entry = getOpenCollection(collectionId);
  if (!entry || !findRequest(entry.collection, requestId)) {
    throw new Error('The request it was meant for is gone.');
  }
  editCollection(collectionId, collection => editRequest(collection, requestId, () => request));
  chooseWhereNone(collectionId, environmentId);
}

/** Always a new document: a second import is a second copy. */
export async function addCollection(
  name: string,
  content: string,
  environmentId: string | undefined
): Promise<string> {
  const document = await createCloudDocumentRecord({ name, type: COLLECTION_TYPE, content });
  upsertCloudDocument(document);
  if (environmentId !== undefined) chooseEnvironment(document.id, environmentId);
  openHostCloudDocumentTab(document.id, document.name, COLLECTION_TYPE, content);
  return document.id;
}

/** Saves an import where the form says, and shows it. */
export const saveImported =
  (context: ImportContext, form: ImportForm, preview: ImportPreview): ImportSteps['save'] =>
  async (content, storedIn) => {
    // Where the form asked for an environment, none is an answer too.
    const environmentId =
      storedIn ?? (needsEnvironment(preview) ? undefined : context.environmentId);
    const name = form.name.trim();
    if (content.kind === 'collection') {
      await addCollection(name, content.content, environmentId);
      return undefined;
    }
    const { request } = content;
    if (context.ref) return fillRequest(context.ref, request, storedIn);
    if (form.collectionId === NO_COLLECTION || isScratch(form.collectionId)) {
      await openNewRequest({ name: name || undefined, request, environmentId });
      return undefined;
    }
    await addRequestTo(form.collectionId, { name, request });
    chooseWhereNone(form.collectionId, storedIn);
    return undefined;
  };
