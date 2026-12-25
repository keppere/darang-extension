import { useRef, useState } from 'react';
import type { HttpField, HttpRequestTemplate } from '@ext/http/shared/collection.types';
import { isLoginBeingTyped, takeUrlLogin } from '@ext/http/shared/credentialFields';
import { readShownUrl, shownUrl } from '@ext/http/shared/urlParams';
import { Input } from '@host/renderer/ui';
import { changeCredential } from './heldCredentials.store';
import type { RequestRef } from './sends.store';
import { variablesTitle, type VariableHint } from './variableMarks';

export interface UrlFieldProps {
  requestRef: RequestRef;
  request: HttpRequestTemplate;
  onChange: (patch: Pick<HttpRequestTemplate, 'url' | 'params'>) => void;
  hintOf: VariableHint;
  problem?: string;
}

const HAS_SIGN_IN =
  'The URL holds a user name and password, and this request already has another sign-in. Take them out of the URL.';

/** The URL with its parameters. A login in it becomes the request's sign-in: a URL is saved as plain text. */
export function UrlField({ requestRef, request, onChange, hintOf, problem }: UrlFieldProps) {
  /** The parameters when the user went into the field. */
  const before = useRef<readonly HttpField[]>(undefined);
  /** A text that may not be saved: it holds a password. */
  const [unsaved, setUnsaved] = useState<{ text: string; error?: string }>();

  const takeOver = (text: string) => {
    const login = takeUrlLogin(text);
    if (login) {
      const kind = request.auth?.kind ?? 'inherit';
      if (kind !== 'inherit' && kind !== 'none') {
        setUnsaved({ text, error: HAS_SIGN_IN });
        return;
      }
      changeCredential(
        { collectionId: requestRef.collectionId, itemId: requestRef.requestId },
        { kind: 'basic', username: login.username, password: '' },
        login.password
      );
    } else if (isLoginBeingTyped(text)) {
      setUnsaved({ text });
      return;
    }
    setUnsaved(undefined);
    before.current ??= request.params;
    onChange(readShownUrl(login?.url ?? text, before.current));
  };

  return (
    <Input
      size="sm"
      aria-label="URL"
      data-testid="http-request-url"
      className="font-mono"
      placeholder="{{baseUrl}}/path"
      spellCheck={false}
      autoComplete="off"
      value={unsaved?.text ?? shownUrl(request)}
      title={variablesTitle(request.url, hintOf)}
      error={unsaved ? unsaved.error : problem}
      onFocus={() => {
        before.current = request.params;
      }}
      onBlur={() => {
        before.current = undefined;
        if (unsaved && !unsaved.error) {
          setUnsaved({
            text: unsaved.text,
            error: 'The port after the host is not a number. This URL is not saved yet.'
          });
        }
      }}
      onChange={event => takeOver(event.target.value)}
    />
  );
}
