import { useEffect, useId, useRef } from 'react';
import type { HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { isLoginBeingTyped, takeUrlLogin } from '@ext/http/shared/credentialFields';
import { readShownUrl, shownUrl } from '@ext/http/shared/urlParams';
import { Input } from '@host/renderer/ui';
import { importCurlInto } from '../transfer/importCurl';
import { changeCredential } from './heldCredentials.store';
import type { RequestRef } from './sends.store';
import { useVariableCard, type VariableCards } from './useVariableCard';
import { variablesTitle, type VariableHint } from './variableMarks';

/** A URL that may not be saved, as it holds a password. */
export interface UnsavedUrl {
  text: string;
  error?: string;
}

const HAS_SIGN_IN =
  'The URL holds a user name and password, and this request already has another sign-in. Take them out of the URL.';
const NO_PASSWORD =
  'The URL holds a user name or key. Take it out of the URL, and enter it under Sign-in.';
const NOT_FINISHED =
  'This looks like a login without its @, or a port that is not a number. The URL is not saved yet.';

/** The same URL, saying why it is not saved. */
export const explained = ({ text, error }: UnsavedUrl): UnsavedUrl => ({
  text,
  error: error ?? NOT_FINISHED
});

export interface UrlFieldProps {
  requestRef: RequestRef;
  request: HttpRequestTemplate;
  onChange: (patch: Pick<HttpRequestTemplate, 'url' | 'params'>) => void;
  unsaved: UnsavedUrl | undefined;
  onUnsavedChange: (unsaved: UnsavedUrl | undefined) => void;
  hintOf: VariableHint;
  variableCards: VariableCards;
  /** What is wrong with the URL that is shown. */
  error: string | undefined;
  onSignInTaken: () => void;
  onEnter: (() => void) | undefined;
}

/**
 * The URL with its parameters. A login in it becomes the request's sign-in: a URL is saved as plain text. A cURL command
 * that is pasted here fills the whole request.
 */
export function UrlField({
  requestRef,
  request,
  onChange,
  unsaved,
  onUnsavedChange,
  hintOf,
  variableCards,
  error,
  onSignInTaken,
  onEnter
}: UrlFieldProps) {
  /** The parameters before the user typed here, and what this made of them: other ones were changed elsewhere since. */
  const edit = useRef<{ before: readonly HttpField[]; made: readonly HttpField[] }>(undefined);

  const text = unsaved?.text ?? shownUrl(request);
  const errorId = useId();
  const { card, handlers } = useVariableCard(text, variableCards);
  const field = useRef<HTMLInputElement>(null);
  const isNew = request.url === '';
  useEffect(() => {
    const focused = document.activeElement;
    // Not from a tree the user moves through with the keyboard, nor from a dialog. The button that made it has done its work.
    const isFree = focused === document.body || focused instanceof HTMLButtonElement;
    if (isNew && isFree) field.current?.focus();
  }, [isNew, requestRef.requestId]);

  const save = (text: string) => {
    const { params } = request;
    const before = edit.current?.made === params ? edit.current.before : params;
    const patch = readShownUrl(text, before);
    edit.current = { before, made: patch.params };
    onChange(patch);
  };
  const takeOver = (text: string) => {
    const login = takeUrlLogin(text);
    if (login) {
      const kind = request.auth?.kind ?? 'inherit';
      const hasOther = kind !== 'inherit' && kind !== 'none';
      if (hasOther || login.password === '') {
        onUnsavedChange({ text, error: hasOther ? HAS_SIGN_IN : NO_PASSWORD });
        // Its beginning may be saved: nothing told it from a host and a port yet.
        save(login.url);
        return;
      }
      changeCredential(
        { collectionId: requestRef.collectionId, itemId: requestRef.requestId },
        { kind: 'basic', username: login.username, password: '' },
        login.password
      );
      onSignInTaken();
    } else if (isLoginBeingTyped(text)) {
      onUnsavedChange({ text });
      return;
    }
    onUnsavedChange(undefined);
    save(login?.url ?? text);
  };

  return (
    // The room for the error is there without one: a line that comes and goes would move the sections while one types.
    <div className="relative pb-4">
      <Input
        {...handlers}
        ref={field}
        size="sm"
        aria-label="URL"
        data-testid="http-request-url"
        className={`font-mono ${error ? 'border-error focus:border-error' : ''}`}
        aria-invalid={error ? true : undefined}
        aria-errormessage={error ? errorId : undefined}
        placeholder="{{baseUrl}}/path"
        spellCheck={false}
        autoComplete="off"
        value={text}
        aria-description={variablesTitle(unsaved?.text ?? request.url, hintOf)}
        onBlur={() => {
          edit.current = undefined;
          if (unsaved) onUnsavedChange(explained(unsaved));
        }}
        onChange={event => takeOver(event.target.value)}
        onKeyDown={event => {
          const { ctrlKey, metaKey, altKey, shiftKey, nativeEvent } = event;
          const isPlain = !(ctrlKey || metaKey || altKey || shiftKey || nativeEvent.isComposing);
          if (event.key === 'Enter' && isPlain) onEnter?.();
        }}
        onPaste={event => {
          if (importCurlInto(requestRef, event.clipboardData.getData('text')))
            event.preventDefault();
        }}
      />
      {error && (
        <p
          id={errorId}
          className="text-error absolute inset-x-0 bottom-0 m-0 truncate text-xs leading-4"
          title={error}
        >
          {error}
        </p>
      )}
      {card}
    </div>
  );
}
