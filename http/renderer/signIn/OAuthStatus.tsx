import type { HttpSignInTarget } from '@ext/http/shared/send.types';
import { Button } from '@host/renderer/ui';
import { AskPanel } from '../request/AskPanel';
import { useOAuthSignIn } from './useOAuthSignIn';

const timeOf = (milliseconds: number): string =>
  new Date(milliseconds).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** The section is often too low for the last line of it. */
const showWhole = (element: HTMLElement | null): void =>
  element?.scrollIntoView({ block: 'nearest' });

export interface OAuthStatusProps {
  target: HttpSignInTarget;
  /** The client secret was typed and is no secret of the environment yet: a sign-in would go without it. */
  isSecretUnsaved: boolean;
}

/** Whether somebody is signed in at the provider, and the way in and out. */
export function OAuthStatus({ target, isSecretUnsaved }: OAuthStatusProps) {
  const signIn = useOAuthSignIn(target, JSON.stringify(target));
  if (target.environmentId === undefined) {
    return (
      <p className="text-text-muted text-xs">
        Choose an environment to sign in: it keeps the sign-in.
      </p>
    );
  }
  const { status, ask, error, isRunning } = signIn;
  return (
    <div className="flex flex-col gap-2 text-xs" data-testid="http-oauth-status">
      <div className="flex flex-wrap items-center gap-2">
        <span className={status?.isSignedIn ? 'text-success' : 'text-text-muted'} role="status">
          {isRunning
            ? 'Waiting for the sign-in…'
            : !status?.isSignedIn
              ? status?.renewsItself
                ? 'Signs in by itself when you send.'
                : 'Not signed in.'
              : status.renewsItself || status.expiresAt === undefined
                ? 'Signed in.'
                : `Signed in until ${timeOf(status.expiresAt)}.`}
        </span>
        {isRunning ? (
          <Button size="sm" onClick={signIn.cancel}>
            Cancel
          </Button>
        ) : (
          <Button
            size="sm"
            disabled={isSecretUnsaved}
            title={isSecretUnsaved ? 'Save the client secret first' : undefined}
            onClick={signIn.start}
          >
            {status?.isSignedIn ? 'Sign in again' : 'Sign in'}
          </Button>
        )}
        {status?.isSignedIn && !isRunning && (
          <Button size="sm" variant="ghost" onClick={() => void signIn.forget()}>
            Forget the sign-in
          </Button>
        )}
      </div>
      {error && (
        <p ref={showWhole} role="alert" className="text-error">
          {error}
        </p>
      )}
      {ask && <AskPanel key={ask.origin} ask={ask} isSignIn onAnswer={signIn.answer} />}
    </div>
  );
}
