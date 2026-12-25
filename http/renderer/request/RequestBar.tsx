import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { Button, Select } from '@host/renderer/ui';
import { isProduction } from './confirmChange';
import type { RequestRef } from './sends.store';
import { UrlField, type UnsavedUrl } from './UrlField';
import type { VariableHint } from './variableMarks';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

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
          options={methods.map(value => ({ value, label: value }))}
          onChange={event => onChange({ method: event.target.value })}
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
