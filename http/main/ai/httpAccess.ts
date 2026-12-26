import { oneLine, type CreateRemoteAccessResult } from '@host/main/aiTools';
import type { DbEnvironment } from '@shared/types/connection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { LivePage } from '@ext/http/shared/live.types';
import type { EngineClient } from '../engineClient';
import type { FinalOutcome } from '../exchange';
import type { LiveConnection, LiveSends } from '../liveSends';
import type { RequestRunner, UnattendedSend } from '../requestRunner';
import type { Sending } from './collections';

/** An environment as the assistant's tools use it. They get neither its secrets nor a way around its questions. */
export interface HttpAccess {
  readonly name: string;
  readonly environment?: DbEnvironment;
  /** Rejects for a request that names another environment itself. */
  send(request: Sending, options: UnattendedSend): Promise<FinalOutcome>;
  /** The live connections the user has open with this environment. */
  liveConnections(): LiveConnection[];
  /** A part of the log of one of them. Rejects for any other. */
  readLive(liveId: string, from: number): Promise<LivePage>;
  /** Forgets a reply once it was read. */
  discard(replyId: string): void;
  close(): void;
}

declare module '@host/main/ai' {
  interface RemoteAccessMap {
    http: HttpAccess;
  }
}

export interface HttpAccessDeps {
  listEnvironments(): Promise<HttpEnvironmentSummary[]>;
  runner: Pick<RequestRunner, 'sendUnattended'>;
  live: Pick<LiveSends, 'openIn'>;
  engine: Pick<EngineClient, 'call' | 'discard'>;
}

export async function openHttpAccess(
  { listEnvironments, runner, live, engine }: HttpAccessDeps,
  environmentId: string
): Promise<CreateRemoteAccessResult<HttpAccess>> {
  const saved = (await listEnvironments()).find(({ id }) => id === environmentId);
  if (!saved) return { ok: false, kind: 'not-found', error: 'It no longer exists.' };
  if (saved.problem === 'locked') {
    return { ok: false, kind: 'locked', error: 'The master secret key is locked.' };
  }
  if (saved.problem) {
    return { ok: false, kind: 'unreachable', error: 'This version of Darang cannot read it.' };
  }
  const closing = new AbortController();
  const { name: savedName } = saved;
  /** Decides by what the request uses: to send it in the environment of the access would be another request. */
  async function refuseOther(own: Sending['ownEnvironment']): Promise<void> {
    if (own === undefined || own.environmentId === environmentId) return;
    const other = (await listEnvironments()).find(({ id }) => id === own.environmentId);
    const who =
      own.source.kind === 'folder' ? `Its folder "${oneLine(own.source.name)}"` : 'The request';
    throw new Error(
      other
        ? `${who} names the environment "${oneLine(other.name)}" (${other.id}), not "${oneLine(savedName)}". Send it with that one.`
        : `${who} names an environment that is not on this device. The user has to choose another one.`
    );
  }
  return {
    ok: true,
    access: {
      name: saved.name,
      environment: saved.environment,
      async send({ ownEnvironment, ...request }, { signal, ...options }) {
        await refuseOther(ownEnvironment);
        return runner.sendUnattended(
          { ...request, environmentId },
          { signal: AbortSignal.any([signal, closing.signal]), ...options }
        );
      },
      liveConnections: () => live.openIn(environmentId),
      async readLive(liveId, from) {
        if (!live.openIn(environmentId).some(connection => connection.liveId === liveId)) {
          throw new Error('This environment has no such connection open.');
        }
        return engine.call('live-read', { liveId, from });
      },
      discard: replyId => engine.discard([replyId]),
      close: () => closing.abort(new Error('The chat turn ended.'))
    }
  };
}
