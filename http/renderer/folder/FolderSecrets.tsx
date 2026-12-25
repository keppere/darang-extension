import { Button, Checkbox } from '@host/renderer/ui';
import type { FolderSecret } from '@ext/http/shared/folder/folder.types';
import { acceptSecret } from './folder.store';
import { showSecret } from './showSecret';

interface FolderSecretsProps {
  secrets: readonly FolderSecret[];
  accepted: readonly string[];
  isWrite: boolean;
  collectionId?: string;
  isLocked: boolean;
}

/** Credentials that are written out. They stop a write until each is moved away or confirmed. */
export function FolderSecrets({
  secrets,
  accepted,
  isWrite,
  collectionId,
  isLocked
}: FolderSecretsProps) {
  if (secrets.length === 0) return null;
  return (
    <section
      aria-label="Credentials"
      data-testid="http-folder-secrets"
      className="border-warning-border bg-warning-muted rounded-md border p-2 text-sm"
    >
      <p className="text-text-primary m-0 font-semibold">
        {isWrite
          ? 'Passwords or tokens are written out here, and everyone who gets the files would have them:'
          : 'Passwords or tokens are written out in the folder, and would be saved in the collection as plain text:'}
      </p>
      <ul className="m-0 mt-1 max-h-40 list-none overflow-y-auto p-0">
        {secrets.map(({ key, label, itemId }) => (
          <li key={key} className="flex items-center gap-2 py-0.5">
            <span className="min-w-0 flex-1 truncate" title={label}>
              {label}
            </span>
            {isWrite && collectionId !== undefined && (
              <>
                <Button
                  size="sm"
                  disabled={isLocked}
                  onClick={() => showSecret(collectionId, itemId)}
                >
                  Show
                </Button>
                <Checkbox
                  label="Write it anyway"
                  aria-label={`Write the credential in ${label} anyway`}
                  checked={accepted.includes(key)}
                  disabled={isLocked}
                  onChange={event => acceptSecret(key, event.target.checked)}
                />
              </>
            )}
          </li>
        ))}
      </ul>
      <p className="text-text-secondary m-0 mt-1">
        {isWrite
          ? 'To keep one out, show it, make it a secret of an environment there, and write again.'
          : 'Make each a secret of an environment afterwards, and write the folder again.'}
      </p>
    </section>
  );
}
