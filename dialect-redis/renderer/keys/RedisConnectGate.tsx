import { useState, type ReactNode } from 'react';
import { errorMessage } from '@shared/utils/errors';
import { connectHostConnection, useHostConnectionStatuses } from '@host/renderer/query';
import { Button } from '@host/renderer/ui';

/** A restored tab is drawn before its connection is open, and what it reads then only fails: it waits for the connection. */
export function RedisConnectGate({
  connectionId,
  purpose,
  children
}: {
  connectionId: string;
  /** "Connect to the server to …" */
  purpose: string;
  children: ReactNode;
}) {
  const status = useHostConnectionStatuses()[connectionId];
  const [failure, setFailure] = useState<string>();
  // A connection the server dropped stays 'connected': the worker opens it again on the next request.
  if (status === 'connected') return children;

  const connect = async () => {
    setFailure(undefined);
    try {
      const result = await connectHostConnection(connectionId);
      if (result.status !== 'connected') setFailure(result.error ?? 'Could not connect.');
    } catch (err) {
      setFailure(errorMessage(err));
    }
  };
  return (
    <div
      className="text-text-secondary flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-xs"
      data-testid="redis-keys-not-connected"
    >
      {status === 'connecting' ? (
        <span role="status">Connecting…</span>
      ) : (
        <>
          <span role={failure ? 'alert' : undefined}>
            {failure ?? `Connect to the server to ${purpose}.`}
          </span>
          <Button size="sm" onClick={() => void connect()} data-testid="redis-keys-connect">
            Connect
          </Button>
        </>
      )}
    </div>
  );
}
