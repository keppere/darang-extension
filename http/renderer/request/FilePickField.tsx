import { useState } from 'react';
import { baseNameOf } from '@ext/http/shared/fileGrants';
import { Button } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '../http.api';

export interface FilePickFieldProps {
  requestId: string;
  path: string;
  onPick: (path: string) => void;
}

/** A path can only be picked, never typed: a collection from elsewhere must not name a file of this device. */
export function FilePickField({ requestId, path, onPick }: FilePickFieldProps) {
  const [error, setError] = useState<string>();
  const pick = async () => {
    setError(undefined);
    try {
      const picked = await httpApi.pickBodyFile(requestId);
      if (picked !== undefined) onPick(picked);
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <Button size="sm" onClick={() => void pick()}>
        {path === '' ? 'Choose file' : 'Change'}
      </Button>
      <span className="min-w-0 truncate font-mono text-xs" title={path}>
        {path === '' ? '' : baseNameOf(path)}
      </span>
      {error && <span className="text-error text-xs">{error}</span>}
    </div>
  );
}
