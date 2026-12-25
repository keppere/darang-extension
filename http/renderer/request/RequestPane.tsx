import { useState, type KeyboardEvent } from 'react';
import { Button, Input, Select } from '@host/renderer/ui';
import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { editRequest, findRequest, renameItem } from '@ext/http/shared/collectionEdits';
import { editCollection, useCollectionsStore } from '../collections/collections.store';
import { ResponsePane } from '../response/ResponsePane';
import { cancelSend, useRequestSend, type RequestRef } from './sends.store';
import { sendRequest } from './sendRequest';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

interface NameFieldProps {
  name: string;
  onRename: (name: string) => void;
}

/** The name is taken over when the field is left: the tree and the tab would follow every letter. */
function NameField({ name, onRename }: NameFieldProps) {
  const [draft, setDraft] = useState<string>();
  const commit = () => {
    if (draft !== undefined) onRename(draft);
    setDraft(undefined);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') commit();
    if (event.key === 'Escape') setDraft(undefined);
  };
  return (
    <Input
      size="sm"
      aria-label="Request name"
      data-testid="http-request-name"
      value={draft ?? name}
      onChange={event => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={handleKeyDown}
    />
  );
}

/** One request of a collection. It reads and edits through the store, so every tab that shows the request is in step. */
export function RequestPane({ collectionId, requestId }: RequestRef) {
  const { running } = useRequestSend({ collectionId, requestId });
  const item = useCollectionsStore(s => {
    const entry = s.open[collectionId];
    return entry && findRequest(entry.collection, requestId);
  });
  if (!item) {
    return (
      <div className="text-text-muted p-6 text-center text-xs" data-testid="http-request-gone">
        This request is no longer in the collection.
      </div>
    );
  }

  const { method, url } = item.request;
  const change = (patch: Partial<HttpRequestTemplate>) =>
    editCollection(collectionId, collection =>
      editRequest(collection, requestId, request => ({ ...request, ...patch }))
    );
  const methods = METHODS.includes(method) ? METHODS : [method, ...METHODS];
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-4" data-testid="http-request-pane">
      <NameField
        key={requestId}
        name={item.name}
        onRename={name =>
          editCollection(collectionId, collection => renameItem(collection, requestId, name))
        }
      />
      <div className="flex items-center gap-2">
        <div className="w-28 shrink-0">
          <Select
            size="sm"
            aria-label="Method"
            data-testid="http-request-method"
            value={method}
            options={methods.map(value => ({ value, label: value }))}
            onChange={event => change({ method: event.target.value })}
          />
        </div>
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            aria-label="URL"
            data-testid="http-request-url"
            className="font-mono"
            placeholder="{{baseUrl}}/path"
            spellCheck={false}
            value={url}
            onChange={event => change({ url: event.target.value })}
          />
        </div>
        {running ? (
          <Button
            size="sm"
            data-testid="http-request-cancel"
            onClick={() => cancelSend({ collectionId, requestId })}
          >
            Cancel
          </Button>
        ) : (
          <Button
            variant="primary"
            size="sm"
            data-testid="http-request-send"
            onClick={() => void sendRequest({ collectionId, requestId })}
          >
            Send
          </Button>
        )}
      </div>
      <ResponsePane collectionId={collectionId} requestId={requestId} />
    </div>
  );
}
