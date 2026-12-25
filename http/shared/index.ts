import type { DocumentKindCore } from '@host/shared/documentKinds';
import type { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { manifest } from '../manifest';
import {
  areCollectionsEquivalent,
  COLLECTION_MAX_BYTES,
  COLLECTION_TYPE,
  emptyCollection,
  serializeCollection
} from './collectionDocument';
import { FOLDER_LAUNCHER_ID, IMPORT_LAUNCHER_ID } from './launcherIds';

const collectionDocumentKind: DocumentKindCore<typeof COLLECTION_TYPE> = {
  id: COLLECTION_TYPE,
  label: 'Collection',
  pluralLabel: 'Collections',
  lowercase: 'collection',
  lowercasePlural: 'collections',
  aiFeatureSummary: 'saved HTTP requests',
  seedContent: () => serializeCollection(emptyCollection()),
  syncPolicy: {
    conflictAware: true,
    pushCleanStrategy: 'cas-with-base',
    // The name's length keeps a rename from reading as an edit.
    baseHashInput: doc => `${doc.name.length}:${doc.name}\u0000${doc.content}`,
    areEquivalent: areCollectionsEquivalent,
    maxPushBytes: COLLECTION_MAX_BYTES
  }
};

/** What the extension adds beside its connection kind: the collection, a document. */
export const httpShared = {
  manifest,
  order: 50,
  documentKind: collectionDocumentKind,
  launcherAppIds: [IMPORT_LAUNCHER_ID, FOLDER_LAUNCHER_ID]
} as const satisfies ExtensionSharedContribution;
