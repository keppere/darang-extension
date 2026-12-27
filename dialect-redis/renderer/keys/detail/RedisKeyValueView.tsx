// ──────────────────────────────────────────────
// A key's value in its detail: a table of entries, or a text.
// ──────────────────────────────────────────────

import { useState, type ReactNode } from 'react';
import { Input } from '@host/renderer/ui';
import type { RedisBytes } from '@ext/dialect-redis/shared/redisKeys';
import { prettyJsonText, singleJsonMatch } from '@ext/dialect-redis/shared/redisJsonText';
import { REDIS_JSON_TYPE } from '@ext/dialect-redis/shared/redisModules';
import { textToBase64 } from '../redisEditBytes';
import { formatRedisByteSize } from '../redisKeysFormat';
import { RedisStreamTools } from '../RedisStreamTools';
import type { RedisKeyTarget } from './redisDrafts.store';
import { isEntriesType } from './redisEntries';
import { RedisEntriesGrid } from './RedisEntriesGrid';
import { shownText, textChangeBytes, withPretty, withText, type LoadedText } from './redisKeyDraft';
import { RedisTextValue, RedisTextViewSwitch, type RedisTextView } from './RedisTextValue';
import type { RedisKeyDetailState } from './useRedisKeyDetail';
import type { LoadedRedisKey } from './useRedisKeyValue';

export const JSON_ROOT = '$';

function ValueLine({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <div className="text-text-secondary flex min-h-9 shrink-0 items-center justify-between gap-2 px-3 py-1 text-xs">
      <span>{label}</span>
      {children}
    </div>
  );
}

const jsonBytes = (text: string): RedisBytes => ({
  bytes: textToBase64(text),
  display: text,
  isUtf8: true
});

interface TextSource {
  readonly value: RedisBytes;
  readonly json?: LoadedText['json'];
  /** Why the text cannot be changed. */
  readonly lock?: string;
}

/** The text of a string or a JSON document; null for a value that is no text. */
function textSourceOf({ value, json }: LoadedRedisKey): TextSource | null {
  if (value?.type === 'string') {
    return {
      value: value.value,
      ...(value.truncated && {
        lock: `Showing the first 1 MB of ${formatRedisByteSize(value.totalBytes)}. A value this long cannot be edited here.`
      })
    };
  }
  if (!json || json.text === null) return null;
  // A `$…` path answers with the list of its matches; a single one is edited as that value.
  const isList = json.path.startsWith('$');
  if (isList && json.text === '[]') return null;
  const single = isList ? singleJsonMatch(json.text) : json.text;
  return {
    value: jsonBytes(single ?? json.text),
    json: { path: json.path, expected: json.text },
    ...(single === null && { lock: 'This path finds several values. Name one of them to edit it.' })
  };
}

/** Whether a text is shown with a line for each value: numbers and words that happen to be JSON are left as they are. */
function isStructuredJson({ display }: RedisBytes): boolean {
  return /^\s*[[{]/.test(display) && prettyJsonText(display) !== null;
}

function JsonPathInput({
  path,
  isLocked,
  onChange
}: {
  path: string;
  isLocked: boolean;
  onChange: (path: string) => void;
}) {
  const [typed, setTyped] = useState(path);
  return (
    <div className="w-48">
      <Input
        size="sm"
        className="font-mono"
        aria-label="JSON path"
        data-testid="redis-json-path"
        title={
          isLocked ? 'Save or discard the change before you go to another path' : 'Enter goes to it'
        }
        value={typed}
        disabled={isLocked}
        spellCheck={false}
        onChange={e => setTyped(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') onChange(typed.trim() || JSON_ROOT);
        }}
      />
    </div>
  );
}

interface RedisKeyValueViewProps {
  readonly target: RedisKeyTarget;
  readonly loaded: LoadedRedisKey;
  readonly detail: RedisKeyDetailState;
  readonly isReadOnly: boolean;
  readonly jsonPath: string;
  readonly onJsonPath: (path: string) => void;
}

export function RedisKeyValueView({
  target,
  loaded,
  detail,
  isReadOnly,
  jsonPath,
  onJsonPath
}: RedisKeyValueViewProps) {
  const [pickedView, setPickedView] = useState<RedisTextView>();
  const { value, entries, draft, isSaving, change } = detail;
  const { type } = loaded.info;
  const isEditable = !isReadOnly && !isSaving;

  const renderText = (source: TextSource) => {
    const isJsonText = isStructuredJson(source.value);
    const views: RedisTextView[] = [
      ...(isJsonText ? (['json'] as const) : []),
      'text',
      ...(source.json ? [] : (['hex'] as const))
    ];
    const view = pickedView && views.includes(pickedView) ? pickedView : views[0];
    const { lock, ...loadedValue } = source;
    const text: LoadedText = { ...loadedValue, isPretty: view === 'json' };
    return (
      <>
        <ValueLine label="Value">
          <div className="flex items-center gap-2">
            {source.json && (
              <JsonPathInput
                key={jsonPath}
                path={jsonPath}
                isLocked={draft.text !== undefined}
                onChange={onJsonPath}
              />
            )}
            <RedisTextViewSwitch
              view={view}
              views={views}
              onChange={next => {
                setPickedView(next);
                if (next !== 'hex' && draft.text) change(withPretty(draft, next === 'json'));
              }}
            />
          </div>
        </ValueLine>
        {lock && (
          <p data-testid="redis-value-locked" className="text-warning px-3 pb-1.5 text-xs">
            {lock}
          </p>
        )}
        <RedisTextValue
          bytes={(draft.text && textChangeBytes(draft.text)) ?? source.value.bytes}
          view={view}
          text={draft.text?.typed ?? shownText(text)}
          isChanged={draft.text !== undefined}
          isEditable={isEditable && lock === undefined}
          onChange={typed => {
            if (typed !== (draft.text?.typed ?? shownText(text))) {
              change(withText(draft, text, typed));
            }
          }}
        />
      </>
    );
  };

  if (isEntriesType(type)) {
    const grid = (
      <RedisEntriesGrid
        key={target.key.bytes}
        type={type}
        entries={entries}
        draft={draft}
        isEditable={isEditable}
        hasMore={value.hasMore}
        isLoadingMore={value.isLoadingMore}
        onLoadMore={value.loadMore}
        onChange={change}
      />
    );
    if (type === 'stream') {
      return (
        <RedisStreamTools
          key={target.key.bytes}
          target={{
            connectionId: target.connectionId,
            database: target.database,
            key: target.key.bytes
          }}
          editable={!isReadOnly}
          onEntriesChanged={() => void value.reload()}
          entries={
            <>
              <ValueLine label="Entries (a stream entry cannot be changed, only deleted)" />
              {grid}
            </>
          }
        />
      );
    }
    return (
      <>
        <ValueLine
          label={isReadOnly ? 'Value' : 'Double-click a cell to edit it. Right-click for more.'}
        />
        {grid}
      </>
    );
  }
  const source = textSourceOf(loaded);
  if (source) return renderText(source);
  if (type === REDIS_JSON_TYPE) {
    return (
      <ValueLine label={`Nothing at ${jsonPath}.`}>
        <JsonPathInput key={jsonPath} path={jsonPath} isLocked={false} onChange={onJsonPath} />
      </ValueLine>
    );
  }
  return (
    <p className="text-text-secondary px-3 py-2 text-xs" data-testid="redis-value-unsupported">
      Darang cannot show a value of type {type}. Its commands work in the console.
    </p>
  );
}
