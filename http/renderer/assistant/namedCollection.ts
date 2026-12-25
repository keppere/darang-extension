import { getScopedCloudDocuments } from '@host/renderer/cloudDocuments';
import { COLLECTION_TYPE } from '@ext/http/shared/collectionDocument';

export const TYPED_CREDENTIAL =
  'The request holds a password, token or key. Leave it out: the user keeps it as a secret of the environment, and the request names it as {{name}}.';

/** A collection of the workspace, whether a tab shows it or not. */
export function collectionNamed(id: string) {
  const document = getScopedCloudDocuments().find(
    candidate => candidate.id === id && candidate.type === COLLECTION_TYPE
  );
  if (!document) throw new Error(`Collection "${id}" was not found.`);
  return document;
}
