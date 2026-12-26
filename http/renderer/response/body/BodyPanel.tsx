import { useRef, useState, type KeyboardEvent } from 'react';
import { Check, Download } from 'lucide-react';
import { Button, Input, SegmentedControl } from '@host/renderer/ui';
import { formatBytesKB, isMac } from '@host/renderer/platform';
import { hostDialogs } from '@host/renderer/uiState';
import { bodyFormatOf, MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import type { HttpBodyView, HttpReply } from '@ext/http/shared/send.types';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';
import { CopyButton } from '../CopyButton';
import { useBriefly } from '../useBriefly';
import { BodyPreview } from '../preview/BodyPreview';
import { previewKindOf } from '../preview/previewKind';
import { suggestedFileName } from '../replyTexts';
import { ReplyTable } from '../table/ReplyTable';
import { BodySearchBar } from './BodySearchBar';
import { BodyText } from './BodyText';
import { readWholeBody } from './readWholeBody';
import { useBodySearch } from './useBodySearch';
import { useBodyView } from './useBodyView';

type Mode = 'pretty' | 'raw' | 'table' | 'preview';

const HOLDS_SECRET = {
  title: 'Save a body that holds a secret?',
  message:
    'The server repeats a secret of the environment in this body. It is hidden here, but the file gets the body as it came, with the secret in plain text.',
  confirmText: 'Save'
};

const SAVED_SECRETS: Record<NonNullable<HttpReply['body']['savedSecrets']>, string> = {
  found:
    'The server repeats a secret of the environment in this body, so the file has that secret in plain text.',
  'not-searched':
    'The file was not searched for secrets of the environment. If the server repeats one, the file has it in plain text.'
};

/** Read to its end: only the start of a long body is here. */
async function holdsSecret({ replyId, body }: HttpReply): Promise<boolean> {
  if (!body.isText || body.firstPart === undefined) return false;
  if (body.firstPart.text.includes(SECRET_MASK)) return true;
  let from = body.firstPart.end < body.size ? 0 : undefined;
  while (from !== undefined) {
    const { matches, next } = await httpApi.searchBody(replyId, from, SECRET_MASK);
    if (matches.length > 0) return true;
    from = next;
  }
  return false;
}

function SaveButton({ reply }: { reply: HttpReply }) {
  const [isSaved, markSaved] = useBriefly();
  const save = async () => {
    const { replyId, body, headers, hops } = reply;
    const disposition = headers.find(({ name }) => /^content-disposition$/i.test(name))?.value;
    const url = hops.at(-1)?.url ?? '';
    try {
      const { contentType } = body;
      if ((await holdsSecret(reply)) && !(await hostDialogs.confirm(HOLDS_SECRET))) return;
      const isWritten = await httpApi.saveBody(
        replyId,
        suggestedFileName({ url, disposition, contentType })
      );
      if (isWritten) markSaved();
    } catch (err) {
      await hostDialogs.alert({ title: 'The body was not saved', message: errorMessage(err) });
    }
  };
  const title = isSaved ? 'Saved' : 'Save the body to a file';
  return (
    <Button variant="icon" size="sm" title={title} aria-label={title} onClick={() => void save()}>
      {isSaved ? <Check size={13} /> : <Download size={13} />}
    </Button>
  );
}

function modesOf(reply: HttpReply, canFormat: boolean, isJson: boolean) {
  const { body } = reply;
  const isTooLong = body.size > MAX_FORMATTED_BYTES;
  return [
    ...(body.isText
      ? [
          {
            value: 'pretty' as const,
            label: 'Pretty',
            disabled: !canFormat,
            title: canFormat
              ? 'Formatted'
              : isTooLong
                ? `Only bodies up to ${formatBytesKB(MAX_FORMATTED_BYTES)} are formatted`
                : 'Only JSON, XML and HTML are formatted'
          },
          { value: 'raw' as const, label: 'Raw', title: 'As it came' },
          ...(isJson
            ? [
                {
                  value: 'table' as const,
                  label: 'Table',
                  disabled: isTooLong,
                  title: isTooLong
                    ? `Only bodies up to ${formatBytesKB(MAX_FORMATTED_BYTES)} are shown as a table`
                    : undefined
                }
              ]
            : [])
        ]
      : []),
    ...(previewKindOf(body) ? [{ value: 'preview' as const, label: 'Preview' }] : [])
  ];
}

/** The body of a reply: formatted, as it came or as it looks, with a search, a filter, and ways to take it along. */
export function BodyPanel({ reply }: { reply: HttpReply }) {
  const { replyId, body } = reply;
  const [chosen, setChosen] = useState<Mode>('pretty');
  const [filter, setFilter] = useState('');
  const [query, setQuery] = useState('');
  const [position, setPosition] = useState({ key: '', at: 0 });
  const searchField = useRef<HTMLInputElement | HTMLTextAreaElement>(null);

  const format = bodyFormatOf(body.contentType, body.firstPart?.text ?? '');
  const canFormat = format !== undefined && body.size <= MAX_FORMATTED_BYTES;
  const modes = modesOf(reply, canFormat, format === 'json');
  const mode =
    modes.find(({ value, disabled }) => value === chosen && !disabled)?.value ??
    modes.find(({ disabled }) => !disabled)?.value;
  const isFilterable = mode === 'pretty' && format === 'json';
  const path = isFilterable ? filter.trim() : '';

  let view: HttpBodyView | undefined;
  if (path !== '') view = { kind: 'filter', path };
  else if (mode === 'pretty' && format) view = { kind: 'formatted', format };
  const hasBody = body.savedTo === undefined && body.size > 0;
  const opened = useBodyView(replyId, hasBody ? view : undefined);
  const isText = mode === 'pretty' || mode === 'raw';
  const isFallback = opened.kind === 'failed' && path === '';
  const bodyId = opened.kind === 'ready' ? opened.bodyId : isFallback ? replyId : undefined;

  const search = useBodySearch(isText && hasBody ? bodyId : undefined, query);
  const searchKey = JSON.stringify([bodyId, query]);
  const lastMatch = Math.max(0, search.matches.length - 1);
  const at = position.key === searchKey ? Math.min(position.at, lastMatch) : 0;
  const move = (step: 1 | -1) => {
    const count = search.matches.length;
    if (count > 0) setPosition({ key: searchKey, at: (at + step + count) % count });
  };

  if (body.savedTo !== undefined) {
    return (
      <div className="flex flex-col gap-2 p-4 text-xs" data-testid="http-body-saved">
        <p className="text-text-primary break-all">Saved to {body.savedTo}</p>
        {body.savedSecrets && (
          <p className="text-warning-text">{SAVED_SECRETS[body.savedSecrets]}</p>
        )}
      </div>
    );
  }
  if (body.size === 0) {
    return <p className="text-text-muted p-4 text-xs">This reply has no body.</p>;
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    const [isWanted, isOther] = isMac
      ? [event.metaKey, event.ctrlKey]
      : [event.ctrlKey, event.metaKey];
    const isPlain = isWanted && !isOther && !event.shiftKey && !event.altKey;
    if (event.key.toLowerCase() !== 'f' || !isPlain || !isText) return;
    event.preventDefault();
    event.stopPropagation();
    searchField.current?.focus();
    searchField.current?.select();
  };

  const kind = previewKindOf(body);
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={handleKeyDown}>
      <div className="border-border-subtle flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        {mode && (
          <SegmentedControl
            size="sm"
            ariaLabel="How to show the body"
            value={mode}
            options={modes}
            onChange={setChosen}
          />
        )}
        {format !== undefined && body.size > MAX_FORMATTED_BYTES && (
          <span className="text-text-muted text-xs">
            Over {formatBytesKB(MAX_FORMATTED_BYTES)}: shown as it came
          </span>
        )}
        {isFilterable && (
          <div className="min-w-40 flex-1">
            <Input
              size="sm"
              className="font-mono"
              placeholder="Filter: $.items[*].name"
              aria-label="Filter by JSONPath"
              data-testid="http-body-filter"
              spellCheck={false}
              value={filter}
              onChange={event => setFilter(event.target.value)}
            />
          </div>
        )}
        {path !== '' &&
          opened.kind === 'ready' &&
          !opened.isPending &&
          opened.count !== undefined && (
            <span role="status" className="text-text-muted text-xs whitespace-nowrap">
              {opened.count === 1 ? '1 value' : `${opened.count.toLocaleString()} values`}
            </span>
          )}
        <div className="ml-auto flex items-center gap-1">
          {isText && (
            <BodySearchBar
              ref={searchField}
              query={query}
              onQuery={setQuery}
              search={search}
              at={at}
              onMove={move}
            />
          )}
          {isText && bodyId !== undefined && (
            <CopyButton label="Copy the body" read={() => readWholeBody(bodyId)} />
          )}
          <SaveButton reply={reply} />
        </div>
      </div>
      {opened.kind === 'failed' && isText && (
        <p role="alert" className="text-text-secondary shrink-0 px-3 py-1.5 text-xs">
          {opened.message}
        </p>
      )}
      {isText && opened.kind === 'loading' && (
        <p className="text-text-muted p-4 text-xs">Formatting the body…</p>
      )}
      {isText && bodyId !== undefined && (
        <BodyText
          key={bodyId}
          bodyId={bodyId}
          label="Body"
          format={format}
          matches={search.matches}
          current={search.matches[at]}
        />
      )}
      {mode === 'table' && <ReplyTable key={replyId} replyId={replyId} />}
      {mode === 'preview' && kind && <BodyPreview key={replyId} reply={reply} kind={kind} />}
      {mode === undefined && (
        <p className="text-text-secondary p-4 text-xs" data-testid="http-body-binary">
          This body is not text ({body.contentType ?? 'the server did not say what it is'}). Save it
          to open it in another app.
        </p>
      )}
    </div>
  );
}
