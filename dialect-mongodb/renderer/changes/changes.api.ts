// ──────────────────────────────────────────────
// changes.api.ts: opens a stream of changes. Its items come from the connection's worker over a port of their own, which
// main posts to this window under the request's id, before or after it answers the call.
// ──────────────────────────────────────────────

import type { DialectStreamMessage } from '@host/shared/dialects';
import { extensionInvoke, onExtensionPort } from '@host/renderer/ipc';
import { log as rootLog } from '@host/renderer/log';
import {
  MONGO_CHANGES_PORT_EVENT,
  type MongoChangesItem,
  type MongoChangesRequest
} from '@ext/dialect-mongodb/shared/changes';
import { bestEffort } from '@shared/utils/async';
import { errorCode, errorMessage } from '@shared/utils/errors';
import { isRecord } from '@shared/utils/guards';

const log = rootLog.child('mongo-changes');

export interface ChangesFailure {
  readonly message: string;
  readonly code?: string;
}

export interface ChangesListener {
  /** `dropped`: how many were lost since the last call, because they came faster than the window took them. */
  onItems(items: readonly MongoChangesItem[], dropped: number): void;
  /** Nothing more comes. Without a failure the connection was closed. */
  onEnd(failure?: ChangesFailure): void;
}

const waiting = new Map<string, (port: MessagePort) => void>();

onExtensionPort(MONGO_CHANGES_PORT_EVENT, (payload, [port]) => {
  if (!port) return;
  const take =
    isRecord(payload) && typeof payload.requestId === 'string'
      ? waiting.get(payload.requestId)
      : undefined;
  if (take) take(port);
  else port.close();
});

/** Returns what closes the stream, also on the server. The listener is not called after that. */
export function openChanges(
  connectionId: string,
  req: MongoChangesRequest,
  listener: ChangesListener
): () => void {
  const requestId = crypto.randomUUID();
  let isClosed = false;
  let port: MessagePort | undefined;

  const close = () => {
    if (isClosed) return;
    isClosed = true;
    waiting.delete(requestId);
    port?.close();
    void bestEffort(
      async () => {
        await extensionInvoke('mongodb:cancel', { connectionId, requestId });
        const stream = await opened.catch(() => undefined);
        if (stream) await extensionInvoke('mongodb:changes-close', { streamId: stream.streamId });
      },
      'close a change stream',
      log
    );
  };
  const end = (failure?: ChangesFailure) => {
    if (isClosed) return;
    close();
    listener.onEnd(failure);
  };

  waiting.set(requestId, arrived => {
    waiting.delete(requestId);
    port = arrived;
    arrived.onmessage = ({ data }: MessageEvent<DialectStreamMessage<MongoChangesItem>>) => {
      if (isClosed) return;
      if (data.kind === 'end') {
        end(data.error === undefined ? undefined : { message: data.error, code: data.errorCode });
        return;
      }
      arrived.postMessage({ kind: 'ack', seq: data.seq });
      listener.onItems(data.items, data.dropped);
    };
    // The worker is gone, or the connection was closed.
    arrived.addEventListener('close', () => end());
    arrived.start();
  });
  const opened = extensionInvoke('mongodb:changes-open', { connectionId, requestId, req });
  opened.catch(err => {
    const code = errorCode(err);
    end({ message: errorMessage(err), ...(typeof code === 'string' && { code }) });
  });
  return close;
}
