import { randomUUID } from 'node:crypto';
import { bestEffort } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import type { HttpRequestSettings } from '../shared/collection.types';
import {
  connectionOptions,
  environmentSecretValues,
  type HttpEnvironment,
  type SecretValue
} from '../shared/environment';
import { allowedOriginsOf } from '../shared/origins';
import type { PreparedRequest } from '../shared/prepareRequest';
import type { HttpSendOutcome } from '../shared/send.types';
import type { Turn } from './conversations';
import type { EngineClient } from './engineClient';

export interface ExchangeDeps {
  engine: Pick<EngineClient, 'call' | 'cancel' | 'discard'>;
  rememberOrigin: RememberOrigin;
  userAgent: string;
}

/** An environment with the id it is saved under. */
export interface OpenEnvironment {
  id: string;
  environment: HttpEnvironment;
}

/** Adds an origin to the ones an environment's secrets may go to. */
export type RememberOrigin = (opened: OpenEnvironment, origin: string) => Promise<void>;

export function createOriginMemory(
  allowOrigin: (environmentId: string, origin: string) => Promise<void>,
  log: Pick<Logger, 'debug'>
): RememberOrigin {
  return async (opened, origin) => {
    const { environment } = opened;
    // What is still running with this environment must not ask again.
    opened.environment = {
      ...environment,
      allowedOrigins: [...environment.allowedOrigins, origin]
    };
    await bestEffort(allowOrigin(opened.id, origin), 'remember an allowed origin', log);
  };
}

export interface Exchange {
  request: PreparedRequest;
  settings?: HttpRequestSettings;
  opened?: OpenEnvironment;
  usesCookies: boolean;
  staysAtTrustedOrigins?: boolean;
  maxBodyBytes: number;
  keepsBodyInMemory?: boolean;
  /** A file the user picked in the system's dialog, for the body of a successful reply. */
  downloadTo?: string;
  /** Secrets the environment does not hold, such as a token. */
  moreSecrets?: readonly SecretValue[];
}

export type FinalOutcome = Exclude<HttpSendOutcome, { kind: 'ask' }>;

/** Sends one request through the engine and passes its questions on to the user. */
export type SendThroughEngine = (exchange: Exchange, turn: Turn) => Promise<FinalOutcome>;

export function createExchange({
  engine,
  rememberOrigin,
  userAgent
}: ExchangeDeps): SendThroughEngine {
  return async (
    { request, settings, opened, usesCookies, moreSecrets = [], ...limits },
    { signal, ask }
  ) => {
    signal.throwIfAborted();
    const id = randomUUID();
    const environment = opened?.environment;
    const stop = (): void => engine.cancel(id);
    signal.addEventListener('abort', stop, { once: true });
    try {
      let outcome = await engine.call('send', {
        sendId: id,
        request: {
          request,
          connection: connectionOptions(settings, environment),
          allowedOrigins: environment ? [...allowedOriginsOf(environment)] : [],
          cookieJarId: usesCookies ? opened?.id : undefined,
          secrets: [...(environment ? environmentSecretValues(environment) : []), ...moreSecrets],
          ...limits,
          userAgent
        }
      });
      while (outcome.kind === 'ask') {
        const { origin, canRemember } = outcome.ask;
        const { isAllowed, shouldRemember } = await ask(outcome.ask);
        outcome = await engine.call('answer', { sendId: id, isAllowed });
        // Only now: the call fails when the question was no longer open.
        if (isAllowed && shouldRemember && canRemember && opened) {
          await rememberOrigin(opened, origin);
        }
      }
      if (!signal.aborted) return outcome;
      // It was cancelled while this was on its way, and nobody will ask for the body.
      if (outcome.kind === 'reply') engine.discard([outcome.reply.replyId]);
      return { kind: 'cancelled' };
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
}
