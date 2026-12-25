import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeOff, Trash2 } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import type { CookieSummary } from '@ext/http/shared/cookieJar';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '../http.api';
import { useIsMounted } from './useIsMounted';

function traitsOf(cookie: CookieSummary): string {
  const { domain, path, isHostOnly, isSecure, isHttpOnly, expiresAt } = cookie;
  return [
    `${isHostOnly ? '' : '.'}${domain}${path}`,
    isSecure && 'only over https://',
    isHttpOnly && 'hidden from scripts',
    expiresAt === undefined
      ? 'until Darang closes'
      : `until ${new Date(expiresAt).toLocaleString()}`
  ]
    .filter(Boolean)
    .join(' · ');
}

interface CookieRowProps {
  environmentId: string;
  cookie: CookieSummary;
  onRemove: () => void;
}

function CookieRow({ environmentId, cookie, onRemove }: CookieRowProps) {
  const [value, setValue] = useState<string>();
  const isMounted = useIsMounted();
  const reveal = async () => {
    try {
      const revealed = await httpApi.revealCookie(environmentId, cookie.id);
      if (revealed === undefined) throw new Error('This cookie has expired or was removed.');
      setValue(revealed);
    } catch (err) {
      if (!isMounted()) return;
      await hostDialogs.alert({ title: 'The value cannot be shown', message: errorMessage(err) });
    }
  };
  const label = value === undefined ? `Show the value of ${cookie.name}` : `Hide ${cookie.name}`;
  return (
    <li className="border-border-subtle flex items-start gap-2 border-b px-3 py-1.5 text-xs">
      <div className="min-w-0 flex-1">
        <div className="font-mono break-all">
          <span className="text-text-secondary font-medium">{cookie.name}</span>
          <span className="text-text-muted"> = </span>
          <span data-testid="http-cookie-value">{value ?? SECRET_MASK}</span>
        </div>
        <div className="text-text-muted break-words">{traitsOf(cookie)}</div>
      </div>
      <Button
        variant="icon"
        size="sm"
        title={label}
        aria-label={label}
        onClick={() => (value === undefined ? void reveal() : setValue(undefined))}
      >
        {value === undefined ? <Eye size={13} /> : <EyeOff size={13} />}
      </Button>
      <Button
        variant="icon"
        size="sm"
        title={`Remove ${cookie.name}`}
        aria-label={`Remove ${cookie.name}`}
        onClick={onRemove}
      >
        <Trash2 size={13} />
      </Button>
    </li>
  );
}

/** The cookies an environment sends and keeps, those of other replies included. For another reply, mount anew. */
export function CookiesPanel({ environmentId }: { environmentId?: string }) {
  const [cookies, setCookies] = useState<readonly CookieSummary[]>();
  const [error, setError] = useState<string>();
  const load = useCallback(async () => {
    if (environmentId === undefined) return [];
    return httpApi.listCookies(environmentId);
  }, [environmentId]);
  useEffect(() => {
    let isCurrent = true;
    load().then(
      list => isCurrent && setCookies(list),
      (err: unknown) => isCurrent && setError(errorMessage(err))
    );
    return () => {
      isCurrent = false;
    };
  }, [load]);

  if (environmentId === undefined) {
    return (
      <p className="text-text-muted p-4 text-xs">
        Cookies are kept with an environment, and this request was sent without one.
      </p>
    );
  }
  if (error !== undefined) {
    return (
      <p role="alert" className="text-text-secondary p-4 text-xs">
        {error}
      </p>
    );
  }
  if (!cookies) return <p className="text-text-muted p-4 text-xs">Loading the cookies…</p>;
  if (cookies.length === 0) {
    return <p className="text-text-muted p-4 text-xs">This environment has no cookies.</p>;
  }
  const remove = async (cookieId?: string) => {
    try {
      await httpApi.removeCookies(environmentId, cookieId);
      setCookies(await load());
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid="http-cookies">
      <div className="flex items-center justify-between gap-2 px-3 py-1.5">
        <span className="text-text-muted text-xs">Kept until Darang closes, on this device.</span>
        <Button size="sm" onClick={() => void remove()}>
          Remove all
        </Button>
      </div>
      <ul>
        {cookies.map(cookie => (
          <CookieRow
            key={cookie.id}
            environmentId={environmentId}
            cookie={cookie}
            onRemove={() => void remove(cookie.id)}
          />
        ))}
      </ul>
    </div>
  );
}
