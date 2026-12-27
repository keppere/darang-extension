import type { Dispatch } from 'react';
import { Button } from '@host/renderer/ui';
import { PopupChoice } from '../table/PopupChoice';
import type { DocumentsAction, DocumentsState } from './documentsState';

type ShownAs = 'table' | 'shell' | 'ejson' | 'tree';

const VIEWS: readonly { value: ShownAs; label: string }[] = [
  { value: 'table', label: 'Table' },
  { value: 'tree', label: 'Tree' },
  { value: 'shell', label: 'JSON (Shell)' },
  { value: 'ejson', label: 'JSON (EJSON)' }
];

interface DocumentsFooterActionsProps {
  readonly state: DocumentsState;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
}

/** The right end of the footer: a real count, and how the documents are shown. */
export function DocumentsFooterActions({
  state,
  isConnected,
  dispatch
}: DocumentsFooterActionsProps) {
  const { view, format } = state;
  return (
    <>
      <CountControl state={state} isConnected={isConnected} dispatch={dispatch} />
      <PopupChoice<ShownAs>
        label="View"
        testId="mongo-documents-view"
        value={view === 'json' ? format : view}
        options={VIEWS}
        onChange={next => {
          if (next === 'shell' || next === 'ejson') {
            dispatch({ type: 'setFormat', format: next });
            dispatch({ type: 'setView', view: 'json' });
          } else {
            dispatch({ type: 'setView', view: next });
          }
        }}
      />
    </>
  );
}

function CountControl({ state, isConnected, dispatch }: DocumentsFooterActionsProps) {
  const { count, page } = state;
  if (count.kind === 'counting' && count.isExact) {
    return (
      <Button
        variant="ghost"
        size="sm"
        data-testid="mongo-documents-stop-count"
        onClick={() => dispatch({ type: 'stopCount' })}
      >
        Counting… Stop
      </Button>
    );
  }
  const isKnown = (count.kind === 'known' && !count.isEstimate) || (page && !page.next);
  if (isKnown || !page) return null;
  return (
    <>
      {count.kind === 'failed' && (
        <span role="alert" className="text-error max-w-80 truncate" title={count.message}>
          Not counted: {count.message}
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        data-testid="mongo-documents-count-exactly"
        disabled={!isConnected}
        title="Counts every matching document, which can take a while"
        onClick={() => dispatch({ type: 'countExactly' })}
      >
        Count Exactly
      </Button>
    </>
  );
}
