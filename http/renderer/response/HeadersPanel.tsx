import { useState } from 'react';
import { Eye } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { isCredentialHeader } from '@ext/http/shared/headers';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import type { ShownHeader } from '@ext/http/shared/send.types';
import { CopyButton } from './CopyButton';

/** Hidden until asked for: a new session is as good as a password. */
const isHidden = (name: string): boolean =>
  /^set-cookie2?$/i.test(name) || isCredentialHeader(name);

export function HeadersPanel({ headers }: { headers: readonly ShownHeader[] }) {
  const [shown, setShown] = useState<readonly number[]>([]);
  if (headers.length === 0) {
    return <p className="text-text-muted p-4 text-xs">This reply has no headers.</p>;
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full table-fixed text-left font-mono text-xs" data-testid="http-headers">
        <colgroup>
          <col className="w-1/3" />
          <col />
          <col className="w-20" />
        </colgroup>
        <thead className="sr-only">
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Value</th>
            <th scope="col">Actions</th>
          </tr>
        </thead>
        <tbody>
          {headers.map(({ name, value }, i) => {
            const isMasked = isHidden(name) && !shown.includes(i);
            return (
              <tr key={i} className="border-border-subtle border-b align-top">
                <th scope="row" className="text-text-secondary px-3 py-1.5 font-medium break-words">
                  {name}
                </th>
                <td className="text-text-primary px-3 py-1.5 break-words">
                  {isMasked ? SECRET_MASK : value}
                </td>
                <td className="px-2 py-0.5 text-right whitespace-nowrap">
                  {isMasked && (
                    <Button
                      variant="icon"
                      size="sm"
                      title={`Show ${name}`}
                      aria-label={`Show ${name}`}
                      onClick={() => setShown([...shown, i])}
                    >
                      <Eye size={13} />
                    </Button>
                  )}
                  <CopyButton label={`Copy ${name}`} read={() => value} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
