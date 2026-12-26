import { useState } from 'react';
import { errorMessage } from '@shared/utils/errors';
import type { CredentialField } from '@ext/http/shared/credentialFields';
import { Button } from '@host/renderer/ui';
import { useItemEnvironment } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';
import { saveCredential, type CredentialPlace } from './heldCredentials.store';

/** Under an empty field whose credential was typed and never became a secret. */
export function ForgottenNote() {
  return (
    <p className="text-warning-text text-xs" data-testid="http-credential-forgotten">
      What was typed here was forgotten when Darang closed. Enter it again.
    </p>
  );
}

export interface CredentialNoteProps {
  place: CredentialPlace;
  field: CredentialField;
  /** It is in the collection already, saved there by an import or another version. */
  isInCollection: boolean;
}

/** Under a field with a credential that is no secret yet: where it is, and the way to make it one. */
export function CredentialNote({ place, field, isInCollection }: CredentialNoteProps) {
  const { environmentId } = useItemEnvironment(place.collectionId, place.itemId);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const [failed, setFailed] = useState<{ environmentId: string; message: string }>();
  const save = async (id: string) => {
    setFailed(undefined);
    try {
      await saveCredential(place, field, id);
    } catch (err) {
      setFailed({ environmentId: id, message: errorMessage(err) });
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" data-testid="http-credential-note">
      <span className={isInCollection ? 'text-warning-text' : 'text-text-muted'}>
        {isInCollection
          ? 'This is saved in the collection as plain text, for everyone who has it.'
          : environment
            ? 'Kept out of the collection, and forgotten when Darang closes. It becomes a secret when you send, or now:'
            : 'Kept out of the collection, and forgotten when Darang closes. Choose an environment to save it in as a secret.'}
      </span>
      {environment && (
        <Button size="sm" variant="secondary" onClick={() => void save(environment.id)}>
          Save as a secret of {environment.name}
        </Button>
      )}
      {failed && failed.environmentId === environmentId && (
        <span className="text-error">{failed.message}</span>
      )}
    </div>
  );
}
