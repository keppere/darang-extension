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
import type { HttpAsk, HttpSendOutcome } from '../shared/send.types';
import type { PreparedCapture, PreparedCheck } from '../shared/checks/prepareChecks';
import { NO_ROOM, type CapturedValues } from './capturedValues';
import type { ScriptHeader } from '../shared/scripts/script.types';
import type { Turn } from './conversations';
import type { EngineOutcome } from './engine/protocol';
import type { EngineClient } from './engineClient';

export interface ExchangeDeps {
  engine: Pick<EngineClient, 'call' | 'cancel' | 'discard'>;
  rememberOrigin: RememberOrigin;
  userAgent: string;
  captured: Pick<CapturedValues, 'secretsOf' | 'keep'>;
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
  /** Names it for the engine. One that is not given is made up. */
  id?: string;
  /** The user looks at it while it is sent: see `EngineRequest.isWatched`. */
  isWatched?: boolean;
  request: PreparedRequest;
  settings?: HttpRequestSettings;
  opened?: OpenEnvironment;
  usesCookies: boolean;
  staysAtOrigin?: boolean;
  maxBodyBytes: number;
  keepsBodyInMemory?: boolean;
  /** A file the user picked in the system's dialog, for the body of a successful reply. */
  downloadTo?: string;
  /** Secrets the environment does not hold, such as a token. */
  moreSecrets?: readonly SecretValue[];
  checks?: readonly PreparedCheck[];
  captures?: readonly PreparedCapture[];
  /** Names of values a script may have put in. See `EngineRequest.mayHold`. */
  mayHold?: readonly string[];
  /** Takes the headers of the reply as they came. The outcome has them masked. */
  takeHeaders?(headers: readonly ScriptHeader[]): void;
  /** The request's name, to say later where a captured value is from. */
  name?: string;
}

export type FinalOutcome = Exclude<HttpSendOutcome, { kind: 'ask' }>;

type ExchangeOutcome = Exclude<FinalOutcome, { kind: 'scripts-not-allowed' }>;

/** The names of an ask that are captured values: a secret of the same name comes before one. */
export function capturedIn(
  { secrets }: HttpAsk,
  opened: OpenEnvironment | undefined,
  captured: Pick<CapturedValues, 'secretsOf'>
): string[] | undefined {
  if (!opened) return undefined;
  const own = new Set(environmentSecretValues(opened.environment).map(({ name }) => name.trim()));
  const names = new Set(captured.secretsOf(opened.id).map(({ name }) => name));
  const found = secrets.filter(name => names.has(name) && !own.has(name));
  return found.length > 0 ? found : undefined;
}

/** Sends one request through the engine and passes its questions on to the user. */
export type SendThroughEngine = (exchange: Exchange, turn: Turn) => Promise<ExchangeOutcome>;

export function createExchange({
  engine,
  rememberOrigin,
  userAgent,
  captured
}: ExchangeDeps): SendThroughEngine {
  /** Keeps what was captured, and takes the values out of what the window gets. */
  function withoutValues(
    { capturedValues, rawHeaders: _, ...outcome }: Extract<EngineOutcome, { kind: 'reply' }>,
    environmentId: string | undefined,
    name: string | undefined
  ): ExchangeOutcome {
    if (!capturedValues || environmentId === undefined) return outcome;
    const refused = captured.keep(environmentId, capturedValues, name);
    if (refused.length === 0) return outcome;
    return {
      ...outcome,
      reply: {
        ...outcome.reply,
        captured: outcome.reply.captured?.map(result =>
          result.problem === undefined && refused.includes(result.variable)
            ? { ...result, problem: NO_ROOM }
            : result
        )
      }
    };
  }

  return async (
    {
      id = randomUUID(),
      request,
      settings,
      opened,
      usesCookies,
      moreSecrets = [],
      name,
      takeHeaders,
      ...limits
    },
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
          secrets: [
            ...(environment ? environmentSecretValues(environment) : []),
            ...moreSecrets,
            ...(opened ? captured.secretsOf(opened.id) : [])
          ],
          ...limits,
          givesHeaders: takeHeaders !== undefined,
          userAgent
        }
      });
      while (outcome.kind === 'ask') {
        const { origin, canRemember } = outcome.ask;
        const { isAllowed, shouldRemember } = await ask({
          ...outcome.ask,
          captured: capturedIn(outcome.ask, opened, captured)
        });
        outcome = await engine.call('answer', { sendId: id, isAllowed });
        // Only now: the call fails when the question was no longer open.
        if (isAllowed && shouldRemember && canRemember && opened) {
          await rememberOrigin(opened, origin);
        }
      }
      if (!signal.aborted) {
        if (outcome.kind !== 'reply') return outcome;
        if (outcome.rawHeaders) takeHeaders?.(outcome.rawHeaders);
        return withoutValues(outcome, opened?.id, name);
      }
      // It was cancelled while this was on its way, and nobody will ask for the body.
      if (outcome.kind === 'reply') engine.discard([outcome.reply.replyId]);
      return { kind: 'cancelled' };
    } finally {
      signal.removeEventListener('abort', stop);
    }
  };
}
