import { ChevronRight } from 'lucide-react';
import { ancestorIds, findItem, findRequest, renameItem } from '@ext/http/shared/collectionEdits';
import { DEFAULT_COLLECTION_NAME } from '@ext/http/shared/singleRequests';
import { Badge, Button } from '@host/renderer/ui';
import { editCollection, isScratch, type OpenCollection } from '../collections/collections.store';
import { showInCollection } from '../collections/collectionTabs';
import { useItemEnvironment } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';
import { isProduction } from './confirmChange';
import { RequestName } from './RequestName';
import { SaveToCollection } from './SaveToCollection';
import type { RequestRef } from './sends.store';

export interface RequestHeaderProps {
  requestRef: RequestRef;
  entry: OpenCollection;
}

/** The first row of a request's tab, as high as that of a query: where the request is, and its name. */
export function RequestHeader({ requestRef, entry: { name, collection } }: RequestHeaderProps) {
  const { collectionId, requestId } = requestRef;
  const { environmentId } = useItemEnvironment(collectionId, requestId);
  const environment = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId));
  const isOnlyHere = isScratch(collectionId);
  const collectionName = isOnlyHere ? DEFAULT_COLLECTION_NAME : name;
  const request = findRequest(collection, requestId);
  const folders = ancestorIds(collection, requestId)
    .reverse()
    .flatMap(id => findItem(collection, id)?.name ?? []);
  const path = [collectionName, ...folders, ...(request ? [request.name] : [])].join(' / ');
  return (
    <div
      className="bg-bg-base border-border flex h-(--header-height) shrink-0 items-center gap-2 border-b p-[8px_16px]"
      data-testid="http-request-header"
    >
      <div className="flex min-w-0 flex-1 items-center gap-0.5">
        {isOnlyHere ? (
          <span className="text-text-muted shrink-1000 truncate text-xs" title={path}>
            {collectionName}
          </span>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            title={`${path}\nShow in the collection`}
            className="-ml-1.5 min-w-8 shrink-1000 px-1.5"
            data-testid="http-request-collection"
            onClick={() => showInCollection(collectionId, requestId)}
          >
            <span className="truncate">{collectionName}</span>
          </Button>
        )}
        <ChevronRight size={12} className="text-text-muted shrink-0" aria-hidden />
        {request && (
          <RequestName
            key={requestId}
            name={request.name}
            title={`${path}\nDouble-click to rename`}
            onRename={next =>
              editCollection(collectionId, current => renameItem(current, requestId, next))
            }
          />
        )}
        {isProduction(environment) && <Badge variant="error">Production</Badge>}
      </div>
      {(isOnlyHere || collection.isDefault) && <SaveToCollection requestRef={requestRef} />}
    </div>
  );
}
