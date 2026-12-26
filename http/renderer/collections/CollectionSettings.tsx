import { useMemo } from 'react';
import { X } from 'lucide-react';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { editDocs, findItem, renameItem } from '@ext/http/shared/collectionEdits';
import { isCredentialName } from '@ext/http/shared/transfer/credentialNames';
import { importedScriptsOf } from '@ext/http/shared/transfer/importedScripts';
import { hasLiteralText } from '@ext/http/shared/variables';
import { Button } from '@host/renderer/ui';
import { useEnvironmentsStore } from '../environments.store';
import { DocsSection } from '../request/DocsSection';
import { FieldTable } from '../request/FieldTable';
import { NameField } from '../request/NameField';
import { ImportedScripts } from '../request/scripts/ImportedScripts';
import { variableHints } from '../request/variableMarks';
import { SignInSection } from '../signIn/SignInSection';
import { editCollection } from './collections.store';
import { hideSettings } from './collectionViews.store';
import { ItemEnvironmentPicker } from './ItemEnvironmentPicker';
import { useItemEnvironment } from './itemEnvironments';

export interface CollectionSettingsProps {
  collectionId: string;
  collection: HttpCollection;
  /** Left out for the collection itself. */
  folderId?: string;
}

function Heading({ children }: { children: string }) {
  return <h3 className="text-text-secondary text-xs font-semibold">{children}</h3>;
}

/** What the requests below a folder, or all of a collection, have in common. */
export function CollectionSettings({
  collectionId,
  collection,
  folderId
}: CollectionSettingsProps) {
  const { environmentId } = useItemEnvironment(collectionId, folderId);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const hintOf = useMemo(
    () => variableHints(environment, collection.variables),
    [environment, collection.variables]
  );
  const item = folderId === undefined ? undefined : findItem(collection, folderId);
  const folder = item?.kind === 'folder' ? item : undefined;
  return (
    <div
      className="@container flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4"
      data-testid="http-collection-settings"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-text-primary truncate text-sm font-semibold">
          {folder ? `Folder ${folder.name}` : 'This collection'}
        </h2>
        <Button
          variant="icon"
          size="sm"
          title="Close the settings"
          aria-label="Close the settings"
          onClick={() => hideSettings(collectionId)}
        >
          <X size={14} />
        </Button>
      </div>
      {folderId !== undefined && !folder ? (
        <p className="text-text-muted text-xs">This folder is no longer in the collection.</p>
      ) : (
        <>
          {folder ? (
            <>
              <NameField
                label="Folder name"
                name={folder.name}
                onRename={name =>
                  editCollection(collectionId, current => renameItem(current, folder.id, name))
                }
              />
              <div className="max-w-xl">
                <ItemEnvironmentPicker
                  collectionId={collectionId}
                  collection={collection}
                  itemId={folder.id}
                />
              </div>
            </>
          ) : (
            <>
              <Heading>Variables</Heading>
              <p className="text-text-muted text-xs">
                For every request of the collection, unless the environment has one of the same
                name.
              </p>
              <FieldTable
                label="Variable"
                fields={collection.variables}
                onChange={variables =>
                  editCollection(collectionId, current => ({ ...current, variables }))
                }
                hintOf={hintOf}
                noteOf={({ name, value }) =>
                  isCredentialName(name, value) &&
                  hasLiteralText(value) && (
                    <p className="text-warning-text pl-7 text-xs">
                      This looks like a credential, and it is saved in the collection as plain text.
                      Make it a secret of an environment instead.
                    </p>
                  )
                }
              />
            </>
          )}
          <Heading>Sign-in</Heading>
          <SignInSection
            place={{ collectionId, itemId: folder?.id }}
            collection={collection}
            environmentId={environmentId}
          />
          {folder && (
            <>
              <Heading>Notes</Heading>
              <div className="flex min-h-48 flex-1 flex-col">
                <DocsSection
                  docs={folder.docs}
                  onChange={docs =>
                    editCollection(collectionId, current => editDocs(current, folder.id, docs))
                  }
                />
              </div>
            </>
          )}
          <ImportedScripts
            scripts={importedScriptsOf(folder ?? collection)}
            ownerName={folder?.name ?? 'This collection'}
          />
        </>
      )}
    </div>
  );
}
