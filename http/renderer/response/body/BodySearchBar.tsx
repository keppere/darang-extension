import type { KeyboardEvent, Ref } from 'react';
import { ChevronDown, ChevronUp, Search } from 'lucide-react';
import { Button, Input } from '@host/renderer/ui';
import { MAX_MATCHES, type BodySearch } from './useBodySearch';

function countText({ matches, isRunning, isCapped, error }: BodySearch, at: number): string {
  if (error !== undefined) return error;
  const count = `${matches.length.toLocaleString()}${isCapped ? '+' : ''}`;
  if (matches.length > 0) return `${(at + 1).toLocaleString()} of ${count}${isRunning ? '…' : ''}`;
  return isRunning ? 'Searching…' : 'No matches';
}

interface BodySearchBarProps {
  ref: Ref<HTMLInputElement | HTMLTextAreaElement>;
  query: string;
  onQuery: (query: string) => void;
  search: BodySearch;
  /** Which of the matches is shown. */
  at: number;
  onMove: (step: 1 | -1) => void;
}

export function BodySearchBar({ ref, query, onQuery, search, at, onMove }: BodySearchBarProps) {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onMove(event.shiftKey ? -1 : 1);
    }
    if (event.key === 'Escape' && query !== '') {
      event.stopPropagation();
      onQuery('');
    }
  };
  const isEmpty = search.matches.length === 0;
  return (
    <div className="flex items-center gap-1">
      <div className="w-44">
        <Input
          ref={ref}
          size="sm"
          leftIcon={<Search size={12} />}
          placeholder="Search the body"
          aria-label="Search the body"
          data-testid="http-body-search"
          spellCheck={false}
          maxLength={1000}
          value={query}
          onChange={event => onQuery(event.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
      {query !== '' && (
        <>
          <span
            role="status"
            data-testid="http-body-search-count"
            title={
              search.isCapped
                ? `Only the first ${MAX_MATCHES.toLocaleString()} are listed.`
                : undefined
            }
            className="text-text-muted text-xs whitespace-nowrap"
          >
            {countText(search, at)}
          </span>
          <Button
            variant="icon"
            size="sm"
            title="Previous match (Shift+Enter)"
            aria-label="Previous match"
            disabled={isEmpty}
            onClick={() => onMove(-1)}
          >
            <ChevronUp size={13} />
          </Button>
          <Button
            variant="icon"
            size="sm"
            title="Next match (Enter)"
            aria-label="Next match"
            disabled={isEmpty}
            onClick={() => onMove(1)}
          >
            <ChevronDown size={13} />
          </Button>
        </>
      )}
    </div>
  );
}
