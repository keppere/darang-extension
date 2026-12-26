import { useState } from 'react';
import { ChevronDown, ChevronRight, Pencil, Trash2 } from 'lucide-react';
import type { HttpExample } from '@ext/http/shared/collection.types';
import { editRequestItem } from '@ext/http/shared/collectionEdits';
import { Button } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { editCollection } from '@ext/http/renderer/collections/collections.store';
import { statusColor } from '@ext/http/renderer/response/replyTexts';
import type { RequestRef } from '../sends.store';

const editExamples = (
  { collectionId, requestId }: RequestRef,
  edit: (examples: HttpExample[]) => HttpExample[]
): void =>
  editCollection(collectionId, collection =>
    editRequestItem(collection, requestId, item => ({
      ...item,
      examples: edit(item.examples ?? [])
    }))
  );

async function askToRename(ref: RequestRef, { id, name }: HttpExample): Promise<void> {
  const typed = await hostDialogs.prompt({
    title: 'Rename Example',
    message: 'Enter new name:',
    promptDefaultValue: name,
    confirmText: 'Rename',
    cancelText: 'Cancel'
  });
  const next = typed?.trim();
  if (!next) return;
  editExamples(ref, examples =>
    examples.map(example => (example.id === id ? { ...example, name: next } : example))
  );
}

async function askToDelete(ref: RequestRef, { id, name }: HttpExample): Promise<void> {
  const isConfirmed = await hostDialogs.confirm({
    title: `Delete ${name}?`,
    message: `The example "${name}" will be deleted. This cannot be undone.`,
    confirmText: 'Delete',
    isDangerous: true
  });
  if (isConfirmed) editExamples(ref, examples => examples.filter(example => example.id !== id));
}

function ExampleDetails({ example }: { example: HttpExample }) {
  const { headers, body, isCut } = example;
  return (
    <div className="flex flex-col gap-2 pt-1 pl-7 text-xs" data-testid="http-example-details">
      {headers.length > 0 && (
        <ul aria-label="Headers" className="m-0 list-none p-0 font-mono">
          {headers.map(({ id, name, value }) => (
            <li key={id} className="break-all">
              <span className="text-text-secondary">{name}:</span> {value}
            </li>
          ))}
        </ul>
      )}
      {body === undefined ? (
        <p className="text-text-muted m-0">This example has no body.</p>
      ) : (
        <pre
          className="border-border-subtle m-0 max-h-80 overflow-auto rounded-md border p-2 font-mono break-all whitespace-pre-wrap"
          data-testid="http-example-body"
        >
          {body}
        </pre>
      )}
      {isCut && <p className="text-text-muted m-0">Only the start of the body was kept.</p>}
    </div>
  );
}

interface ExamplesSectionProps {
  requestRef: RequestRef;
  examples: readonly HttpExample[];
}

/** The replies saved with this request. */
export function ExamplesSection({ requestRef, examples }: ExamplesSectionProps) {
  const [openId, setOpenId] = useState<string>();
  if (examples.length === 0) {
    return (
      <p className="text-text-muted m-0 text-xs">
        No examples yet. Send the request, and save its reply as an example.
      </p>
    );
  }
  return (
    <ul aria-label="Examples" className="m-0 flex list-none flex-col gap-1 p-0">
      {examples.map(example => {
        const { id, name, status, statusText } = example;
        const isOpen = id === openId;
        return (
          <li key={id} data-testid="http-example">
            <div className="flex items-center gap-1 text-xs">
              <Button
                variant="ghost"
                size="sm"
                className="min-w-0 flex-1 justify-start"
                aria-expanded={isOpen}
                icon={isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                onClick={() => setOpenId(isOpen ? undefined : id)}
              >
                <span className="truncate">{name}</span>
              </Button>
              <span className={`shrink-0 font-semibold ${statusColor(status)}`}>
                {status > 0 ? `${status} ${statusText}` : statusText}
              </span>
              <Button
                variant="icon"
                size="sm"
                title="Rename"
                aria-label={`Rename ${name}`}
                onClick={() => void askToRename(requestRef, example)}
              >
                <Pencil size={13} />
              </Button>
              <Button
                variant="icon"
                size="sm"
                title="Delete"
                aria-label={`Delete ${name}`}
                onClick={() => void askToDelete(requestRef, example)}
              >
                <Trash2 size={13} />
              </Button>
            </div>
            {isOpen && <ExampleDetails example={example} />}
          </li>
        );
      })}
    </ul>
  );
}
