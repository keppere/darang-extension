import { useState } from 'react';
import { Eye, EyeOff, Trash2 } from 'lucide-react';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { SECRET_MASK } from '@ext/http/shared/markedText';
import type { HttpCapturedValue } from '@ext/http/shared/send.types';
import { Button } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '@ext/http/renderer/http.api';
import { useIsMounted } from '@ext/http/renderer/response/useIsMounted';

interface ValueRowProps {
  environmentId: string;
  captured: HttpCapturedValue;
  onRemove: () => void;
}

function ValueRow({ environmentId, captured, onRemove }: ValueRowProps) {
  const { name, from, capturedAt } = captured;
  const [value, setValue] = useState<string>();
  const isMounted = useIsMounted();
  const reveal = async () => {
    try {
      const revealed = await httpApi.revealCaptured(environmentId, name);
      if (revealed === undefined) throw new Error('This value is no longer kept.');
      setValue(revealed);
    } catch (err) {
      if (!isMounted()) return;
      await hostDialogs.alert({ title: 'The value cannot be shown', message: errorMessage(err) });
    }
  };
  const label = value === undefined ? `Show the value of ${name}` : `Hide ${name}`;
  return (
    <li className="border-border-subtle flex items-start gap-2 border-b py-1 text-xs">
      <div className="min-w-0 flex-1">
        <div className="font-mono break-all">
          <span className="text-text-secondary font-medium">{name}</span>
          <span className="text-text-muted"> = </span>
          <span data-testid="http-captured-value">{value ?? SECRET_MASK}</span>
        </div>
        <div className="text-text-muted break-words">
          {from ? `From ${from}, ` : ''}
          {new Date(capturedAt).toLocaleTimeString()}
        </div>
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
        title={`Clear ${name}`}
        aria-label={`Clear ${name}`}
        onClick={onRemove}
      >
        <Trash2 size={13} />
      </Button>
    </li>
  );
}

interface CapturedValuesProps {
  environment: Pick<HttpEnvironmentSummary, 'id' | 'name'>;
  values: readonly HttpCapturedValue[];
}

/** What is kept for an environment now, from any request. */
export function CapturedValues({ environment, values }: CapturedValuesProps) {
  if (values.length === 0) return null;
  const remove = async (name?: string) => {
    try {
      await httpApi.removeCaptured(environment.id, name);
    } catch (err) {
      await hostDialogs.alert({ title: 'Nothing was cleared', message: errorMessage(err) });
    }
  };
  return (
    <section aria-label="Captured values" data-testid="http-captured">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-text-secondary m-0 text-xs font-semibold">
          Kept for {environment.name}
        </h3>
        <Button size="sm" onClick={() => void remove()}>
          Clear all
        </Button>
      </div>
      <ul className="m-0 list-none p-0">
        {values.map(captured => (
          <ValueRow
            // A new value starts hidden again.
            key={`${captured.name} ${captured.capturedAt}`}
            environmentId={environment.id}
            captured={captured}
            onRemove={() => void remove(captured.name)}
          />
        ))}
      </ul>
    </section>
  );
}
