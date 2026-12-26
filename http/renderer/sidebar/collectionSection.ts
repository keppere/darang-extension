/** The sidebar section of a collection: its key is this and the id of the document. */
export const COLLECTION_SECTION_PREFIX = 'http-collection:';

export const collectionSectionKey = (collectionId: string): string =>
  COLLECTION_SECTION_PREFIX + collectionId;
