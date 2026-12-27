import { Input } from '@host/renderer/ui';
import type { RedisKeyTarget } from './redisDrafts.store';
import type { LoadedRedisKey } from './useRedisKeyValue';
import { expiryText } from '../redisExpiry';
import type { RedisKeyDraft } from './redisKeyDraft';

const DATE = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit'
});

/** The last moment a `Date` can say; Redis takes a longer expiry. */
const LAST_DATE = 8.64e15;

function expiryHint(draft: RedisKeyDraft, { info, readAt }: LoadedRedisKey): string {
  if ((draft.expiry ?? expiryText(info.ttlMs)).trim() === '') {
    return 'Empty: it never expires';
  }
  if (draft.expiry !== undefined) return 'Counts from the moment you save';
  const at = readAt + Number(info.ttlMs);
  return at > LAST_DATE ? '' : `Redis removes it on ${DATE.format(at)}`;
}

const changedClass = (isChanged: boolean) => (isChanged ? 'border-l-2! border-l-warning!' : '');

interface KeyFactFieldsProps {
  readonly target: RedisKeyTarget;
  readonly loaded: LoadedRedisKey;
  readonly draft: RedisKeyDraft;
  readonly isEditable: boolean;
  readonly onName: (name: string) => void;
  readonly onExpiry: (typed: string) => void;
}

/** The key's name and its expiry, edited in place. */
export function KeyFactFields({
  target,
  loaded,
  draft,
  isEditable,
  onName,
  onExpiry
}: KeyFactFieldsProps) {
  return (
    <div className="border-border-subtle grid shrink-0 grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3 border-b px-3 py-2.5">
      <Input
        size="sm"
        label="Key name"
        className={`font-mono ${changedClass(draft.name !== undefined)}`}
        data-testid="redis-key-name"
        value={draft.name ?? target.key.display}
        readOnly={!isEditable}
        spellCheck={false}
        onChange={e => onName(e.target.value)}
      />
      <Input
        size="sm"
        label="Expires in"
        className={changedClass(draft.expiry !== undefined)}
        data-testid="redis-key-expiry"
        placeholder="No expiry"
        hint={expiryHint(draft, loaded)}
        value={draft.expiry ?? expiryText(loaded.info.ttlMs)}
        readOnly={!isEditable}
        spellCheck={false}
        onChange={e => onExpiry(e.target.value)}
      />
    </div>
  );
}
