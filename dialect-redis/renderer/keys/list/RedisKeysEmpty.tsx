import { Button } from '@host/renderer/ui';
import { normalizeRedisMatchPattern } from '../redisKeysFormat';
import type { RedisKeySearch } from './redisKeyListReducer';

const CASE_HINT = 'Upper and lower case matter.';

/** The words of a pattern without its wildcards, for a search that looks anywhere in the name. */
function plainPart(pattern: string): string {
  return pattern
    .split(/[*?[\]\\]+/)
    .reduce((longest, part) => (part.length > longest.length ? part : longest), '');
}

interface RedisKeysEmptyProps {
  readonly search: RedisKeySearch;
  /** The search was stopped before it had seen every key. */
  readonly isStopped: boolean;
  readonly onSearch: (search: RedisKeySearch) => void;
}

/** What the table says instead of rows, and what may help. */
export function RedisKeysEmpty({ search, isStopped, onSearch }: RedisKeysEmptyProps) {
  let title = 'This database has no keys yet.';
  let hint = '';
  let plain = '';
  if (isStopped) {
    title = 'Stopped before a key was found.';
  } else if (search.mode === 'content') {
    title = `No document in ${search.index} matches this query.`;
  } else if (search.text.trim() !== '') {
    const text = search.text.trim();
    title = `No key matches ${text}`;
    const isPattern = normalizeRedisMatchPattern(text) === text;
    plain = isPattern ? plainPart(text) : '';
    hint = isPattern
      ? 'A pattern has to match the whole key name, and upper and lower case matter. * stands for any text, ? for one character.'
      : `Check the spelling. ${CASE_HINT}`;
  } else if (search.type !== '') {
    title = 'No key has this type.';
  }
  return (
    <div
      data-testid="redis-keys-empty"
      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 p-6 text-center text-xs"
    >
      <span className="text-text-primary text-sm">{title}</span>
      {hint !== '' && <span className="text-text-secondary max-w-md">{hint}</span>}
      {plain !== '' && search.mode === 'name' && (
        <Button
          size="sm"
          variant="secondary"
          className="pointer-events-auto"
          data-testid="redis-keys-search-inside"
          onClick={() => onSearch({ ...search, text: plain })}
        >
          Search for names that contain “{plain}”
        </Button>
      )}
    </div>
  );
}
