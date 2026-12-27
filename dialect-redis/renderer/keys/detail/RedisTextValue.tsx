// ──────────────────────────────────────────────
// A string, or a JSON document's value at a path, in the text editor.
// ──────────────────────────────────────────────

import { lazy, Suspense } from 'react';
import { SegmentedControl } from '@host/renderer/ui';
import { decodeBase64Bytes, formatRedisHexDump } from '../redisKeysFormat';

const TextBox = lazy(async () => ({
  default: (await import('@host/renderer/textEditor')).TextBox
}));

export type RedisTextView = 'json' | 'text' | 'hex';

const VIEW_LABELS: Readonly<Record<RedisTextView, string>> = {
  json: 'JSON',
  text: 'Text',
  hex: 'Hex'
};

export function RedisTextViewSwitch({
  view,
  views,
  onChange
}: {
  view: RedisTextView;
  views: readonly RedisTextView[];
  onChange: (view: RedisTextView) => void;
}) {
  return (
    <SegmentedControl
      size="sm"
      ariaLabel="Show the value as"
      value={view}
      options={views.map(value => ({ value, label: VIEW_LABELS[value] }))}
      onChange={onChange}
    />
  );
}

interface RedisTextValueProps {
  /** What Hex shows, in base64: the value with its unsaved change. */
  readonly bytes: string;
  readonly view: RedisTextView;
  readonly text: string;
  readonly isChanged: boolean;
  readonly isEditable: boolean;
  readonly onChange: (typed: string) => void;
}

export function RedisTextValue({
  bytes,
  view,
  text,
  isChanged,
  isEditable,
  onChange
}: RedisTextValueProps) {
  if (view === 'hex') {
    return (
      <pre
        data-testid="redis-value-hex"
        className="text-text-primary min-h-0 flex-1 overflow-auto px-3 py-2 font-mono text-xs"
      >
        {formatRedisHexDump(decodeBase64Bytes(bytes))}
      </pre>
    );
  }
  return (
    <div
      data-testid="redis-value-text"
      className={`min-h-32 flex-1 overflow-hidden border-l-2 ${isChanged ? 'border-warning' : 'border-transparent'}`}
    >
      <Suspense fallback={<p className="text-text-muted p-2 text-xs">Loading the editor…</p>}>
        <TextBox
          label="Value"
          value={text}
          language={view === 'json' ? 'json' : 'plaintext'}
          readOnly={!isEditable}
          exposeAs="e2eRedisValue"
          onChange={onChange}
        />
      </Suspense>
    </div>
  );
}
