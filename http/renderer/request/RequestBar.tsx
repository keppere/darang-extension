import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { canSendMethod } from '@ext/http/shared/prepareRequest';
import { Button, Select } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { isProduction } from './confirmChange';
import type { RequestRef } from './sends.store';
import { UrlField, type UnsavedUrl } from './UrlField';
import type { VariableHint } from './variableMarks';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
/** No method: a space cannot be in one. */
const OTHER = 'other method';

/** One that is not in the list, such as `PROPFIND`. */
async function askForMethod(current: string): Promise<string | undefined> {
  const typed = await hostDialogs.prompt({
    title: 'Another method',
    message: 'The method to send the request with:',
    promptPlaceholder: 'PROPFIND',
    promptDefaultValue: METHODS.includes(current) ? undefined : current,
    confirmText: 'Use',
    validator: value => ({
      isValid: canSendMethod(value.trim()),
      message: 'A method is one word, such as PROPFIND. CONNECT cannot be sent.'
    })
  });
  return typed?.trim() || undefined;
}

export interface RequestBarProps {
  requestRef: RequestRef;
  request: HttpRequestTemplate;
  environment: HttpEnvironmentSummary | undefined;
  onChange: (patch: Partial<HttpRequestTemplate>) => void;
  unsavedUrl: UnsavedUrl | undefined;
  onUnsavedUrlChange: (unsaved: UnsavedUrl | undefined) => void;
  hintOf: VariableHint;
  problem?: string;
  isRunning: boolean;
  onSend: () => void;
  onCancel: () => void;
}

/** What is sent and where to, and Send. It is marked while that is production. */
export function RequestBar({
  requestRef,
  request,
  environment,
  onChange,
  unsavedUrl,
  onUnsavedUrlChange,
  hintOf,
  problem,
  isRunning,
  onSend,
  onCancel
}: RequestBarProps) {
  const { method } = request;
  const methods = METHODS.includes(method) ? METHODS : [method, ...METHODS];
  const isMarked = isProduction(environment);
  return (
    <div
      data-testid="http-request-bar"
      data-production={isMarked || undefined}
      className={`flex flex-wrap items-start justify-between gap-2 rounded-md border p-1.5 ${isMarked ? 'border-error bg-error-subtle' : 'border-transparent'}`}
    >
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label="Method"
          data-testid="http-request-method"
          value={method}
          options={[
            ...methods.map(value => ({ value, label: value })),
            { value: OTHER, label: 'Other…' }
          ]}
          onChange={event => {
            const { value } = event.target;
            if (value !== OTHER) onChange({ method: value });
            else void askForMethod(method).then(other => other && onChange({ method: other }));
          }}
        />
      </div>
      <div className="order-last min-w-0 basis-full @lg:order-none @lg:flex-1 @lg:basis-0">
        <UrlField
          requestRef={requestRef}
          request={request}
          onChange={onChange}
          unsaved={unsavedUrl}
          onUnsavedChange={onUnsavedUrlChange}
          hintOf={hintOf}
          problem={problem}
        />
      </div>
      {isRunning ? (
        <Button size="sm" data-testid="http-request-cancel" onClick={onCancel}>
          Cancel
        </Button>
      ) : (
        <Button
          variant={isMarked ? 'danger' : 'primary'}
          size="sm"
          data-testid="http-request-send"
          title="Send (Ctrl+Enter)"
          onClick={onSend}
        >
          Send
        </Button>
      )}
    </div>
  );
}
