// ──────────────────────────────────────────────
// collectionActions.ts: what the items of the collection menus do. The menus load it when one is picked, because the
// dialogs and tabs need a window and the menus load without one.
// ──────────────────────────────────────────────

import { confirmByName, hostDialogs } from '@host/renderer/dialogs';
import { mongoTerminology } from '@ext/dialect-mongodb/shared/caps/terminology';
import { errorMessage } from '@shared/utils/errors';
import {
  closeCollectionTabs,
  followCollectionRename,
  MONGO_INDEXES_TAB_KIND,
  MONGO_SCHEMA_TAB_KIND,
  openChangesTab,
  openCollectionTab,
  type MongoCollectionRef
} from '../collectionTabs';
import { callMongo } from '../mongo.api';
import { MONGO_PIPELINE_TAB_KIND } from '../pipeline/pipelineTab';

export const openSchema = (ref: MongoCollectionRef) =>
  openCollectionTab(MONGO_SCHEMA_TAB_KIND, ref);

export const openIndexes = (ref: MongoCollectionRef) =>
  openCollectionTab(MONGO_INDEXES_TAB_KIND, ref);

export const openPipeline = (ref: MongoCollectionRef) =>
  openCollectionTab(MONGO_PIPELINE_TAB_KIND, ref);

export const watchChanges = openChangesTab;

/** Whether it was done; a failure is shown here. */
async function isDone(work: Promise<unknown>): Promise<boolean> {
  try {
    await work;
    return true;
  } catch (err) {
    await hostDialogs.alert({ title: 'Error', message: errorMessage(err) });
    return false;
  }
}

/** Asks for the new name. Whether the collection has it now, with its open tabs. */
export async function renameCollection(ref: MongoCollectionRef): Promise<boolean> {
  const { connectionId, database, collection } = ref;
  const typed = await hostDialogs.prompt({
    title: 'Rename Collection',
    message: `The new name of "${database}.${collection}". Views and programs that use the old name do not follow it.`,
    promptPlaceholder: 'New name',
    promptDefaultValue: collection,
    confirmText: 'Rename',
    cancelText: 'Cancel'
  });
  const newName = typed?.trim();
  if (!newName || newName === collection) return false;
  const request = { database, collection, newName };
  if (!(await isDone(callMongo(connectionId, 'mongo.renameCollection', request)))) return false;
  followCollectionRename(ref, newName);
  return true;
}

export interface DropOptions {
  readonly isView: boolean;
  /** The name of the connection, when it is tagged as production. */
  readonly productionName?: string;
}

/** Drops it once the user confirmed: by its name for a collection, whose documents go with it. */
export async function dropCollection(
  ref: MongoCollectionRef,
  { isView, productionName }: DropOptions
): Promise<boolean> {
  const { connectionId, database, collection } = ref;
  const { dropTableLabel, deleteTableConsequence } = mongoTerminology;
  const isConfirmed = isView
    ? await hostDialogs.confirm({
        title: 'Drop View',
        message: `Drop view "${database}.${collection}"? This cannot be undone.`,
        confirmText: 'Drop',
        isDangerous: true
      })
    : await confirmByName({
        title: productionName ? `${dropTableLabel} on Production` : dropTableLabel,
        kind: 'collection',
        name: collection,
        qualifiedName: `${database}.${collection}`,
        consequence:
          deleteTableConsequence +
          (productionName ? ` "${productionName}" is tagged PRODUCTION.` : '')
      });
  if (!isConfirmed) return false;
  const request = { database, collection };
  if (!(await isDone(callMongo(connectionId, 'mongo.dropCollection', request)))) return false;
  closeCollectionTabs(ref);
  return true;
}
