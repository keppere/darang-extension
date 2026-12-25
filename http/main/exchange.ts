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
  allowOrigin(environmentId: string, origin: string): Promise<void>;
  userAgent: string;
  log: Pick<Logger, 'debug'>;
}

/** An environment with the id it is saved under. */
export interface OpenEnvironment {
  id: string;
  environment: HttpEnvironment;
}

export interface Exchange {
  /** Unique among what runs at the same time. */
  id: string;
  request: PreparedRequest;
  settings?: HttpRequestSettings;
  opened?: OpenEnvironment;
  usesCookies: boolean;
  maxBodyBytes: number;
  /** Secrets the environment does not hold, such as a token. */
  moreSecrets?: readonly SecretValue[];
}

export type FinalOutcome = Exclude<HttpSendOutcome, { kind: 'ask' }>;

/** Sends one request through the engine and passes its questions on to the user. */
export type SendThroughEngine = (exchange: Exchange, turn: Turn) => Promise<FinalOutcome>;

export function createExchange({
  engine,
  allowOrigin,
  userAgent,
  log
}: ExchangeDeps): SendThroughEngine {
  return async (
    { id, request, settings, opened, usesCookies, maxBodyBytes, moreSecrets = [] },
    { signal, ask }
  ) => {
    signal.throwIfAborted();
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
          maxBodyBytes,
          userAgent
        }
      });
      while (outcome.kind === 'ask') {
        const { origin, canRemember } = outcome.ask;
        const { isAllowed, shouldRemember } = await ask(outcome.ask);
        outcome = await engine.call('answer', { sendId: id, isAllowed });
        // Only now: the call fails when the question was no longer open.
        if (isAllowed && shouldRemember && canRemember && opened) {
          await bestEffort(allowOrigin(opened.id, origin), 'remember an allowed origin', log);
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
