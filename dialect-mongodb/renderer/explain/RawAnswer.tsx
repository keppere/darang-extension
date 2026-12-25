import { useMemo, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { hostDialogs } from '@host/renderer/dialogs';
import { Button } from '@host/renderer/ui';
import { writeHostClipboardText } from '@host/renderer/uiState';
import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { numberText } from './planText';

/** The window slows down with much more text than this in one element. */
const MAX_SHOWN = 200_000;

/** The server's whole answer, for what the tree leaves out. */
export function RawAnswer({ reply }: { readonly reply: MongoValue }) {
  const text = useMemo(() => prettyShellText(reply), [reply]);
  const [isCopied, setIsCopied] = useState(false);
  const isCut = text.length > MAX_SHOWN;
  const copy = async () => {
    const { success, error } = await writeHostClipboardText(text);
    if (success) setIsCopied(true);
    else await hostDialogs.alert({ title: 'Error', message: error ?? 'Nothing was copied' });
  };
  return (
    <div className="flex flex-col gap-2 p-3" data-testid="mongo-explain-raw">
      <div className="flex items-center gap-2 text-xs">
        <Button
          variant="secondary"
          size="sm"
          data-testid="mongo-explain-copy"
          onClick={() => void copy()}
        >
          {isCopied ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
          {isCopied ? 'Copied' : 'Copy'}
        </Button>
        {isCut && (
          <span className="text-text-secondary">
            The first {numberText(MAX_SHOWN)} characters are shown. Copy takes all of them.
          </span>
        )}
      </div>
      <pre className="text-text-primary m-0 font-mono text-xs wrap-anywhere whitespace-pre-wrap select-text">
        {isCut ? text.slice(0, MAX_SHOWN) : text}
      </pre>
    </div>
  );
}
