import { useState, type ReactNode } from 'react';
import { connectHostConnection } from '@host/renderer/query';
import { Button } from '@host/renderer/ui';
import { errorMessage } from '@shared/utils/errors';

/** The middle of the tab when there is no page to show. */
export function CentredMessage({
  testId,
  title,
  children
}: {
  readonly testId: string;
  readonly title: string;
  readonly children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="text-text-secondary flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm"
    >
      <p className="text-text-primary m-0 font-medium">{title}</p>
      {children}
    </div>
  );
}

const NOTICE_TONES = {
  info: 'text-text-secondary',
  warning: 'bg-warning-subtle text-text-primary',
  error: 'bg-error-subtle text-error'
} as const;

/** One line above the documents. */
export function Notice({
  testId,
  tone,
  children
}: {
  readonly testId: string;
  readonly tone: keyof typeof NOTICE_TONES;
  readonly children: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      role={tone === 'error' ? 'alert' : 'status'}
      className={`border-border-subtle flex items-center gap-2 border-b px-3 py-1 text-xs ${NOTICE_TONES[tone]}`}
    >
      {children}
    </div>
  );
}

export function ConnectButton({ connectionId }: { readonly connectionId: string }) {
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string>();
  const connect = async () => {
    setIsConnecting(true);
    setError(undefined);
    try {
      setError((await connectHostConnection(connectionId)).error);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setIsConnecting(false);
    }
  };
  return (
    <>
      <Button
        variant="secondary"
        size="sm"
        data-testid="mongo-documents-connect"
        loading={isConnecting}
        onClick={() => void connect()}
      >
        Connect
      </Button>
      {error && (
        <span role="alert" className="text-error text-xs">
          {error}
        </span>
      )}
    </>
  );
}
