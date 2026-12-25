import { useState } from 'react';
import { errorMessage } from '@shared/utils/errors';
import { Button } from '@host/renderer/ui';
import { useCollectionView } from '../collections/collectionViews.store';
import { useEnvironmentsStore } from '../environments.store';
import { saveCredentials, type CredentialPlace } from './heldCredentials.store';

export interface CredentialNoteProps {
  place: CredentialPlace;
  /** It is in the collection already, saved there by an import or another version. */
  isInCollection: boolean;
}

/** Under a field with a credential that is no secret yet: where it is, and the way to make it one. */
export function CredentialNote({ place, isInCollection }: CredentialNoteProps) {
  const { environmentId } = useCollectionView(place.collectionId);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const [error, setError] = useState<string>();
  const save = async (id: string) => {
    setError(undefined);
    try {
      await saveCredentials(place, id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="http-credential-note">
      <span className={isInCollection ? 'text-warning-text' : 'text-text-muted'}>
        {isInCollection
          ? 'This is saved in the collection as plain text, for everyone who has it.'
          : environment
            ? 'Kept out of the collection. It becomes a secret when you send, or now:'
            : 'Kept out of the collection. Choose an environment to save it in as a secret.'}
      </span>
      {environment && (
        <Button size="sm" variant="secondary" onClick={() => void save(environment.id)}>
          Save as a secret of {environment.name}
        </Button>
      )}
      {error && <span className="text-error">{error}</span>}
    </div>
  );
}
