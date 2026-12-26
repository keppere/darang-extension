import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { prepareCaptures, prepareChecks } from '@ext/http/shared/checks/prepareChecks';
import type {
  HttpCapture,
  HttpCheck,
  HttpRequestTemplate
} from '@ext/http/shared/collection.types';
import { connectionOptions, parseEnvironment } from '@ext/http/shared/environment';
import { allowedOriginsOf } from '@ext/http/shared/origins';
import { prepareRequest } from '@ext/http/shared/prepareRequest';
import { createVariableScope } from '@ext/http/shared/variables';
import { createHttpEngine } from '../engine';
import { createTunnelDesk, type TunnelDeskDeps } from '@ext/http/main/tunnelDesk';
import type { LiveNotice } from '../live/liveDesk';
import type { EngineAnswer, EngineCalls, EngineOutcome } from '../protocol';
import { createTrust } from '../secureContext';
import { TEST_CA } from './certificates';

export const MAX_TEST_BODY = 5 * 1024 * 1024;

const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

interface TestEngineOptions extends Partial<Pick<TunnelDeskDeps, 'lease' | 'nameOf'>> {
  roots?: string[];
  onLive?(notice: LiveNotice): void;
}

/** The engine with its commands as functions, a folder of its own, and main's desk for the tunnels it asks for. */
export async function startEngine({
  roots = [TEST_CA],
  onLive,
  lease = async () => expect.fail('no tunnel was expected'),
  nameOf = async () => 'bastion'
}: TestEngineOptions = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'darang-http-'));
  const bodyFolder = join(folder, 'bodies');
  const notices: LiveNotice[] = [];
  const waiting = new Map<number, (answer: EngineAnswer) => void>();
  let nextId = 0;
  const desk = createTunnelDesk({ lease, nameOf, log: silent }, answer => {
    void handle({ type: 'tunnel', ...answer });
  });
  const handle = createHttpEngine({
    post: message => {
      if (!('type' in message)) waiting.get(message.id)?.(message);
      else if (message.type === 'live') {
        notices.push(message);
        onLive?.(message);
      } else if (message.type !== 'partial-file') desk.onRequest(message);
    },
    trust: createTrust(() => roots),
    log: silent
  });
  await handle({ type: 'start', bodyFolder });

  async function call<M extends keyof EngineCalls>(
    method: M,
    params: EngineCalls[M]['params']
  ): Promise<EngineCalls[M]['result']> {
    const id = nextId++;
    const answer = await new Promise<EngineAnswer>(resolve => {
      waiting.set(id, resolve);
      void handle({ type: 'call', id, method, params } as Parameters<typeof handle>[0]);
    });
    if (!answer.ok) throw new Error(answer.message);
    return answer.result as EngineCalls[M]['result'];
  }

  return {
    folder,
    bodyFolder,
    call,
    handle,
    /** What the engine told of its live connections. */
    notices,
    /** Fills in a request for an environment and sends it, as main does. */
    send(
      template: Partial<HttpRequestTemplate> & { url: string },
      environmentFields: object = {},
      {
        sendId = `send-${nextId}`,
        maxBodyBytes = MAX_TEST_BODY,
        cookieJarId,
        downloadTo,
        checks,
        captures,
        isWatched
      }: {
        sendId?: string;
        maxBodyBytes?: number;
        cookieJarId?: string;
        downloadTo?: string;
        checks?: readonly HttpCheck[];
        captures?: readonly HttpCapture[];
        isWatched?: boolean;
      } = {}
    ): Promise<EngineOutcome> {
      const parsed = parseEnvironment(environmentFields);
      if (!parsed.ok) throw new Error(parsed.reason);
      const { environment } = parsed;
      const request = { method: 'GET', params: [], headers: [], ...template };
      const scope = createVariableScope({ environment });
      const prepared = prepareRequest(request, scope);
      if (!prepared.ok) throw new Error(JSON.stringify(prepared.problems));
      return call('send', {
        sendId,
        request: {
          request: prepared.request,
          connection: connectionOptions(request.settings, environment),
          cookieJarId,
          allowedOrigins: [...allowedOriginsOf(environment)],
          secrets: environment.secrets,
          maxBodyBytes,
          downloadTo,
          checks: checks && prepareChecks(checks, scope),
          captures: captures && prepareCaptures(captures, { environment, collectionVariables: [] }),
          isWatched,
          userAgent: 'Darang/test'
        }
      });
    },
    stop: () => rm(folder, { recursive: true, force: true })
  };
}

const servers = new Set<Server>();

/** Listens on a free port of this machine until `closeServers`. Without a host, on IPv6 too. */
export async function listen(
  server: Server,
  options: { host?: string } = { host: '127.0.0.1' }
): Promise<number> {
  servers.add(server);
  await new Promise<void>(resolve => server.listen({ port: 0, ...options }, resolve));
  return (server.address() as AddressInfo).port;
}

export async function serve(handler: http.RequestListener): Promise<string> {
  return `http://127.0.0.1:${await listen(http.createServer(handler))}`;
}

export function closeServers(): void {
  for (const server of servers) {
    server.close();
    if (server instanceof http.Server) server.closeAllConnections();
  }
  servers.clear();
}
