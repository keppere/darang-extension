import type { HttpRequestTemplate } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { canSendMethod } from '@ext/http/shared/prepareRequest';
import { Copy, FileDown } from 'lucide-react';
import { Button, Select } from '@host/renderer/ui';
import { hostDialogs } from '@host/renderer/uiState';
import { methodColor } from '../collections/MethodLabel';
import { TransferButton } from '../transfer/TransferButton';
import { requestCopyItems } from '../transfer/transferMenu';
import { isProduction } from './confirmChange';
import type { RequestRef } from './sends.store';
import { UrlField, type UnsavedUrl } from './UrlField';
import type { VariableCards } from './useVariableCard';
import type { VariableHint } from './variableMarks';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
/** No method: a space cannot be in one. */
const OTHER = 'other method';
const SOCKET = 'web socket';
const methodStyle = (method: string) => `font-mono font-semibold ${methodColor(method)}`;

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
  // As it goes out: Node sends every method in capitals.
  return typed?.trim().toUpperCase() || undefined;
}

export interface RequestBarProps {
  requestRef: RequestRef;
  request: HttpRequestTemplate;
  environment: HttpEnvironmentSummary | undefined;
  onChange: (patch: Partial<HttpRequestTemplate>) => void;
  onChooseSocket: () => void;
  unsavedUrl: UnsavedUrl | undefined;
  onUnsavedUrlChange: (unsaved: UnsavedUrl | undefined) => void;
  hintOf: VariableHint;
  variableCards: VariableCards;
  problem?: string;
  isRunning: boolean;
  /** What the button that ends the open connection says. */
  stopLabel: string | undefined;
  onStop: () => void;
  /** A login in the URL became the request's sign-in. */
  onSignInTaken: () => void;
  onSend: () => void;
  /** Sends the request, and writes the reply to a file. */
  onDownload: () => void;
  onCancel: () => void;
}

/** What is sent and where to, and Send. It is marked while that is production. */
export function RequestBar({
  requestRef,
  request,
  environment,
  onChange,
  onChooseSocket,
  unsavedUrl,
  onUnsavedUrlChange,
  hintOf,
  variableCards,
  problem,
  isRunning,
  stopLabel,
  onStop,
  onSignInTaken,
  onSend,
  onDownload,
  onCancel
}: RequestBarProps) {
  const { method, socket } = request;
  const methods = METHODS.includes(method) ? METHODS : [method, ...METHODS];
  const isMarked = isProduction(environment);
  const error = unsavedUrl ? unsavedUrl.error : problem;
  const sendLabel = socket ? 'Connect' : 'Send';
  return (
    <div
      data-testid="http-request-bar"
      data-production={isMarked || undefined}
      className="relative isolate flex flex-wrap items-start justify-between gap-2 px-[7px] pt-[7px]"
    >
      {isMarked && (
        // Behind the row, and not its own frame: that would be empty where the URL field keeps room for its error.
        <div
          aria-hidden
          className={`border-error bg-error-subtle pointer-events-none absolute inset-x-0 top-0 -z-10 rounded-md border ${error ? 'bottom-0' : 'bottom-[9px]'}`}
        />
      )}
      <div className="w-28 shrink-0">
        <Select
          size="sm"
          aria-label="Method"
          data-testid="http-request-method"
          value={socket ? SOCKET : method}
          options={[
            ...methods.map(value => ({ value, label: value, labelClassName: methodStyle(value) })),
            { value: SOCKET, label: 'WebSocket', labelClassName: methodStyle('WS') },
            { value: OTHER, label: 'Other…' }
          ]}
          onChange={event => {
            const { value } = event.target;
            if (value === SOCKET) onChooseSocket();
            else if (value !== OTHER) onChange({ method: value, socket: undefined });
            else {
              void askForMethod(method).then(
                other => other && onChange({ method: other, socket: undefined })
              );
            }
          }}
        />
      </div>
      <div className="order-last min-w-0 basis-full @sm:order-none @sm:flex-1 @sm:basis-0">
        <UrlField
          requestRef={requestRef}
          request={request}
          onChange={onChange}
          unsaved={unsavedUrl}
          onUnsavedChange={onUnsavedUrlChange}
          hintOf={hintOf}
          variableCards={variableCards}
          error={error}
          onSignInTaken={onSignInTaken}
          onEnter={isRunning || stopLabel !== undefined ? undefined : onSend}
        />
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {stopLabel !== undefined ? (
          <Button size="sm" data-testid="http-request-stop" onClick={onStop}>
            {stopLabel}
          </Button>
        ) : isRunning ? (
          <Button size="sm" data-testid="http-request-cancel" onClick={onCancel}>
            Cancel
          </Button>
        ) : (
          <Button
            variant={isMarked ? 'danger' : 'primary'}
            size="sm"
            data-testid="http-request-send"
            title={`${sendLabel} (Ctrl+Enter)`}
            onClick={onSend}
          >
            {sendLabel}
          </Button>
        )}
        <TransferButton
          label="Copy request"
          icon={<Copy size={14} />}
          items={() => requestCopyItems(requestRef.collectionId, requestRef.requestId)}
        />
        {!socket && (
          <Button
            variant="icon"
            size="sm"
            title="Send and download: choose a file first, and write the body straight to it, whatever its size"
            aria-label="Send and download"
            data-testid="http-send-download"
            disabled={isRunning}
            onClick={onDownload}
          >
            <FileDown size={14} />
          </Button>
        )}
      </div>
    </div>
  );
}
