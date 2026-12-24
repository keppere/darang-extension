import type { Dispatch } from 'react';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { Button, Select } from '@host/renderer/ui';
import {
  PAGE_SIZES,
  rangeText,
  type DocumentsAction,
  type DocumentsQuery,
  type DocumentCount,
  type DocumentsPage
} from './documentsState';

const PAGE_SIZE_OPTIONS = PAGE_SIZES.map(size => ({ value: size, label: `${size} per page` }));

export interface DocumentsPagerProps {
  readonly page?: DocumentsPage;
  readonly count: DocumentCount;
  readonly query: DocumentsQuery;
  readonly pageSize: number;
  readonly isLoading: boolean;
  readonly isConnected: boolean;
  readonly dispatch: Dispatch<DocumentsAction>;
}

export function DocumentsPager({
  page,
  count,
  query,
  pageSize,
  isLoading,
  isConnected,
  dispatch
}: DocumentsPagerProps) {
  const isBusy = isLoading || !isConnected;
  return (
    <div className="border-border bg-bg-surface text-text-secondary flex items-center gap-2 border-t px-2 py-1 text-xs">
      <Button
        variant="icon"
        size="sm"
        title="Refresh"
        aria-label="Refresh documents"
        data-testid="mongo-documents-refresh"
        disabled={isBusy}
        onClick={() => dispatch({ type: 'refresh' })}
      >
        <RefreshCw size={13} />
      </Button>
      <span data-testid="mongo-documents-range" className="tabular-nums">
        {page && rangeText(page, count)}
      </span>
      <CountControl count={count} query={query} isConnected={isConnected} dispatch={dispatch} />
      <div className="ml-auto w-32">
        <Select
          size="sm"
          aria-label="Documents per page"
          data-testid="mongo-documents-page-size"
          value={pageSize}
          options={PAGE_SIZE_OPTIONS}
          disabled={!isConnected}
          onChange={event =>
            dispatch({ type: 'setPageSize', pageSize: Number(event.target.value) })
          }
        />
      </div>
      <Button
        variant="icon"
        size="sm"
        title="Previous page"
        aria-label="Previous page"
        data-testid="mongo-documents-previous"
        disabled={isBusy || !page || page.trail.length === 1}
        onClick={() => dispatch({ type: 'previous' })}
      >
        <ChevronLeft size={14} />
      </Button>
      <Button
        variant="icon"
        size="sm"
        title="Next page"
        aria-label="Next page"
        data-testid="mongo-documents-next"
        disabled={isBusy || !page?.next}
        onClick={() => dispatch({ type: 'next' })}
      >
        <ChevronRight size={14} />
      </Button>
    </div>
  );
}

function CountControl({
  count,
  query,
  isConnected,
  dispatch
}: Pick<DocumentsPagerProps, 'count' | 'query' | 'isConnected' | 'dispatch'>) {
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
  if (count.kind === 'known' && !count.isEstimate) return null;
  // The count op takes no collation, so its number could differ from what the pages show.
  const hasCollation = query.collationEjson !== undefined;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        data-testid="mongo-documents-count-exactly"
        disabled={!isConnected || hasCollation}
        title={
          hasCollation
            ? 'A count cannot use the collation yet'
            : 'Counts every matching document, which can take a while'
        }
        onClick={() => dispatch({ type: 'countExactly' })}
      >
        Count exactly
      </Button>
      {count.kind === 'failed' && (
        <span role="alert" className="text-error min-w-0 truncate" title={count.message}>
          Not counted: {count.message}
        </span>
      )}
    </>
  );
}
