import { useId, useState } from 'react';
import type { HttpAsk } from '@ext/http/shared/send.types';
import { Button, Checkbox } from '@host/renderer/ui';

export interface AskPanelProps {
  ask: HttpAsk;
  /** It is a message over a connection that is open already. */
  isMessage?: boolean;
  onAnswer: (answer: { isAllowed: boolean; shouldRemember?: boolean }) => void;
}

const namesText = (what: string, names: readonly string[]): string =>
  names.length === 0 ? '' : `the ${what}${names.length === 1 ? '' : 's'} ${names.join(', ')}`;

/** What waits for the user: whether secrets or files may go to an address the environment does not list. */
export function AskPanel({ ask, isMessage = false, onAnswer }: AskPanelProps) {
  const textId = useId();
  const [shouldRemember, setShouldRemember] = useState(false);
  const { origin, secrets, captured = [], sendsFiles, isRedirect, isSignIn, canRemember } = ask;
  const isCaptured = (name: string): boolean => captured.includes(name);
  const what = [
    namesText(
      'secret',
      secrets.filter(name => !isCaptured(name))
    ),
    namesText('captured value', secrets.filter(isCaptured)),
    sendsFiles && 'the files of this request'
  ]
    .filter(Boolean)
    .join(' and ');
  return (
    <div
      role="alertdialog"
      aria-label={`Send to ${origin}?`}
      aria-describedby={textId}
      data-testid="http-ask"
      className="border-warning-border bg-warning-subtle flex flex-col gap-2 rounded-md border p-3 text-xs"
    >
      <p id={textId}>
        {isRedirect
          ? 'The server sends this request on to '
          : isSignIn
            ? 'The sign-in goes to '
            : `This ${isMessage ? 'message' : 'request'} goes to `}
        <code className="font-mono font-semibold">{origin}</code>
        {`, which is not an address of this environment. It would get ${what || (isSignIn ? 'the sign-in' : 'this request')}.`}
      </p>
      {canRemember && (
        <Checkbox
          label={`Always allow ${origin} for this environment`}
          checked={shouldRemember}
          onChange={event => setShouldRemember(event.target.checked)}
        />
      )}
      <div className="flex gap-2">
        <Button size="sm" autoFocus onClick={() => onAnswer({ isAllowed: false })}>
          Do not send
        </Button>
        <Button
          size="sm"
          variant="warning"
          onClick={() =>
            onAnswer({ isAllowed: true, shouldRemember: canRemember && shouldRemember })
          }
        >
          Send
        </Button>
      </div>
    </div>
  );
}
