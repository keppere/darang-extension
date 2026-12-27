// ──────────────────────────────────────────────
// The Keys tab's header: search by name or by content, the type filter and New key.
// ──────────────────────────────────────────────

import { useEffect, useEffectEvent, useRef, useState, type KeyboardEvent } from 'react';
import { Play, Plus, Search } from 'lucide-react';
import { Button, Input, SegmentedControl, Select } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { EVERY_TYPE, REDIS_TYPE_OPTIONS } from '../redisKeyTypes';
import type { RedisKeySearch } from './redisKeyListReducer';
import { readIndexFields, useRedisSearchIndexes } from './useRedisSearchIndexes';

/** After the last letter: long enough not to scan for every one of them. */
const TYPING_PAUSE_MS = 300;

const MODES = [
  { value: 'name' as const, label: 'By name' },
  { value: 'content' as const, label: 'By content' }
];

const SEARCH_ICON = <Search size={13} aria-hidden="true" />;

interface SearchFieldsProps {
  readonly onSearch: (search: RedisKeySearch) => void;
  /** Moves the keyboard to the table. */
  readonly onEnterTable: () => void;
}

interface NameSearchProps extends SearchFieldsProps {
  readonly text: string;
  readonly type: string;
}

function NameSearch({ text: shownText, type, onSearch, onEnterTable }: NameSearchProps) {
  const [text, setText] = useState(shownText);
  // "Clear" and the hints of the empty table change the search from outside.
  const [syncedText, setSyncedText] = useState(shownText);
  if (syncedText !== shownText) {
    setSyncedText(shownText);
    setText(shownText);
  }

  const search = (next: { text: string; type: string }) => {
    if (next.text !== shownText || next.type !== type) onSearch({ mode: 'name', ...next });
  };
  const searchTyped = useEffectEvent(() => search({ text, type }));
  useEffect(() => {
    const timer = setTimeout(searchTyped, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter') search({ text, type });
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onEnterTable();
    }
  };
  return (
    <>
      <div className="min-w-0 flex-1">
        <Input
          size="sm"
          value={text}
          leftIcon={SEARCH_ICON}
          aria-label="Search keys by name"
          data-testid="redis-keys-search"
          placeholder="Search the server: cart, or a pattern such as session:a*"
          spellCheck={false}
          onChange={e => setText(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label="Key type"
          data-testid="redis-keys-type"
          value={type || EVERY_TYPE}
          options={REDIS_TYPE_OPTIONS}
          onChange={({ target: { value } }) =>
            search({ text, type: value === EVERY_TYPE ? '' : value })
          }
        />
      </div>
    </>
  );
}

interface ContentSearchProps extends SearchFieldsProps {
  readonly connectionId: string;
  /** The search that is shown, once there was one. */
  readonly shown?: Extract<RedisKeySearch, { mode: 'content' }>;
}

function ContentSearch({ connectionId, shown, onSearch, onEnterTable }: ContentSearchProps) {
  const [pickedIndex, setPickedIndex] = useState(shown?.index);
  const [query, setQuery] = useState(shown?.query ?? '');
  const [error, setError] = useState<string>();
  const lastRun = useRef(0);

  const run = async (nextIndex: string) => {
    const id = ++lastRun.current;
    setError(undefined);
    try {
      const fields = await readIndexFields(connectionId, nextIndex);
      if (id !== lastRun.current) return;
      onSearch({ mode: 'content', index: nextIndex, query: query.trim() || '*', fields });
    } catch (err) {
      if (id === lastRun.current) setError(errorMessage(err));
    }
  };
  // Leaving "By content" must not bring its answer into the list of names.
  useEffect(
    () => () => {
      lastRun.current += 1;
    },
    []
  );
  const { names, error: listError } = useRedisSearchIndexes(connectionId, ([first]) => {
    if (first !== undefined && pickedIndex === undefined) void run(first);
  });
  const index = pickedIndex ?? names?.[0] ?? '';

  if (names?.length === 0) {
    return (
      <span className="text-text-muted min-w-0 flex-1 truncate" data-testid="redis-search-none">
        {listError ?? 'This server has no search index. FT.CREATE makes one.'}
      </span>
    );
  }
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && index !== '') void run(index);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      onEnterTable();
    }
  };
  return (
    <>
      <div className="w-36 shrink-0">
        <Select
          size="sm"
          aria-label="Search index"
          data-testid="redis-search-index"
          value={index}
          options={(names ?? []).map(name => ({ value: name, label: name }))}
          onChange={e => {
            setPickedIndex(e.target.value);
            void run(e.target.value);
          }}
        />
      </div>
      <div className="min-w-0 flex-1">
        <Input
          size="sm"
          value={query}
          leftIcon={SEARCH_ICON}
          aria-label="Search query"
          data-testid="redis-search-query"
          placeholder="Example: @roast:{dark} @price:[0 4]"
          aria-invalid={error !== undefined}
          className={error ? 'border-error' : ''}
          spellCheck={false}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
        />
      </div>
      {error && (
        <span
          role="alert"
          data-testid="redis-search-error"
          title={error}
          className="text-error max-w-[40%] truncate"
        >
          {error}
        </span>
      )}
      <Button
        size="sm"
        variant="secondary"
        icon={<Play size={12} />}
        disabled={index === ''}
        data-testid="redis-search-run"
        onClick={() => void run(index)}
      >
        Run
      </Button>
    </>
  );
}

export interface RedisKeysHeaderProps extends SearchFieldsProps {
  readonly connectionId: string;
  readonly search: RedisKeySearch;
  readonly canSearchContent: boolean;
  /** Absent on a read-only connection. */
  readonly onNewKey?: () => void;
}

export function RedisKeysHeader({
  connectionId,
  search,
  canSearchContent,
  onSearch,
  onEnterTable,
  onNewKey
}: RedisKeysHeaderProps) {
  const [mode, setMode] = useState(search.mode);
  const [syncedMode, setSyncedMode] = useState(search.mode);
  if (syncedMode !== search.mode) {
    setSyncedMode(search.mode);
    setMode(search.mode);
  }
  const switchMode = (next: RedisKeySearch['mode']) => {
    setMode(next);
    // A search by content needs an index first: the fields of that mode run it.
    if (next === 'name' && search.mode !== 'name') onSearch({ mode: 'name', text: '', type: '' });
  };
  return (
    <div
      data-testid="redis-keys-header"
      className="border-border bg-bg-panel flex h-[36px] shrink-0 items-center gap-2 border-b px-2 text-xs"
    >
      {canSearchContent && (
        <SegmentedControl
          size="sm"
          className="shrink-0"
          ariaLabel="Search keys"
          value={mode}
          options={MODES}
          onChange={switchMode}
        />
      )}
      {mode === 'name' ? (
        <NameSearch
          text={search.mode === 'name' ? search.text : ''}
          type={search.mode === 'name' ? search.type : ''}
          onSearch={onSearch}
          onEnterTable={onEnterTable}
        />
      ) : (
        <ContentSearch
          connectionId={connectionId}
          shown={search.mode === 'content' ? search : undefined}
          onSearch={onSearch}
          onEnterTable={onEnterTable}
        />
      )}
      {onNewKey && (
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0"
          icon={<Plus size={13} />}
          data-testid="redis-keys-new-key"
          onClick={onNewKey}
        >
          New key
        </Button>
      )}
    </div>
  );
}
