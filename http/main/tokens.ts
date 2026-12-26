import type { HttpOAuth2 } from '../shared/collection.types';
import { environmentSecretValues, type SecretValue } from '../shared/environment';
import { plainText, secretNamesIn, secretText, type MarkedText } from '../shared/markedText';
import {
  fillOAuth,
  isExpired,
  parseTokenReply,
  tokenRequest,
  type FilledOAuth,
  type OAuthToken
} from '../shared/oauth';
import { createSecretFinder, maskSecrets } from '../shared/secretFinder';
import type { RequestProblem } from '../shared/send.types';
import type { FillProblem, VariableScope } from '../shared/variables';
import type { CapturedValues } from './capturedValues';
import type { Turn } from './conversations';
import type { EngineClient } from './engineClient';
import type { OpenEnvironment, SendThroughEngine } from './exchange';
import { createLines } from './lines';
import type { TokenStore } from './tokenStore';

const TOKEN_TIMEOUT_MS = 30_000;
const MAX_TOKEN_REPLY_BYTES = 1024 * 1024;

export type TokenOutcome =
  | { kind: 'token'; token: OAuthToken }
  | { kind: 'problems'; problems: RequestProblem[] }
  /** `error` is the code the standard gives the reason. */
  | { kind: 'failed'; message: string; error?: string }
  | { kind: 'cancelled' };

/** One OAuth 2.0 sign-in with everything it needs. */
export interface SignInUse {
  auth: HttpOAuth2;
  opened: OpenEnvironment | undefined;
  scope: VariableScope;
}

/** A sign-in that can be asked for a token. */
export interface ReadyUse extends SignInUse {
  opened: OpenEnvironment;
  filled: FilledOAuth;
}

export const problemsAt = (
  problems: readonly FillProblem[]
): { kind: 'problems'; problems: RequestProblem[] } => ({
  kind: 'problems',
  problems: problems.map(problem => ({ ...problem, place: 'sign-in' }))
});

export function readyUse(
  use: SignInUse
): { ok: true; use: ReadyUse } | { ok: false; problems: readonly FillProblem[] } {
  const { opened } = use;
  if (!opened) return { ok: false, problems: [{ kind: 'sign-in-needs-environment' }] };
  const filled = fillOAuth(use.auth, use.scope);
  if (!filled.ok) return filled;
  return { ok: true, use: { ...use, opened, filled: filled.value } };
}

export interface TokenDeps {
  engine: Pick<EngineClient, 'call' | 'discard'>;
  sendThroughEngine: SendThroughEngine;
  store: TokenStore;
  captured: Pick<CapturedValues, 'secretsOf'>;
}

/** The fields of a token request that say what is asked for. */
export type TokenFields = readonly (readonly [string, MarkedText])[];

export interface Tokens {
  ask(use: ReadyUse, fields: TokenFields, turn: Turn): Promise<TokenOutcome>;
  askWithClient(use: ReadyUse, turn: Turn): Promise<TokenOutcome>;
  /** The saved token, or a new one if that takes no user. */
  current(use: ReadyUse, turn: Turn): Promise<TokenOutcome>;
  stored(use: ReadyUse): Promise<OAuthToken | undefined>;
  save(use: ReadyUse, token: OAuthToken, signal: AbortSignal): Promise<void>;
  forget(use: ReadyUse): Promise<void>;
}

export function createTokens({ engine, sendThroughEngine, store, captured }: TokenDeps): Tokens {
  /** So that many requests at once ask for one token, and a refresh token is used once. */
  const lines = createLines();
  const lineOf = ({ opened, filled }: ReadyUse): string => `${opened.id} ${filled.identity}`;

  async function askForToken(
    { opened, filled }: ReadyUse,
    fields: TokenFields,
    turn: Turn
  ): Promise<TokenOutcome> {
    const moreSecrets = fields.flatMap(([, value]): SecretValue[] =>
      secretNamesIn(value).map(name => ({ name, value: value.text }))
    );
    const outcome = await sendThroughEngine(
      {
        request: tokenRequest(filled, fields),
        // A redirect would hand the client's secret on to another address.
        settings: { timeoutMs: TOKEN_TIMEOUT_MS, followRedirects: false },
        opened,
        usesCookies: false,
        maxBodyBytes: MAX_TOKEN_REPLY_BYTES,
        keepsBodyInMemory: true,
        moreSecrets
      },
      { ...turn, ask: question => turn.ask({ ...question, isSignIn: true }) }
    );
    if (outcome.kind === 'failed') {
      return { kind: 'failed', message: `Asking for a token failed. ${outcome.message}` };
    }
    if (outcome.kind !== 'reply') return outcome;
    const { replyId, status } = outcome.reply;
    try {
      const bytes = await engine.call('read-raw', { replyId });
      const reply = parseTokenReply(status, new TextDecoder().decode(bytes), Date.now());
      if (reply.ok) return { kind: 'token', token: reply.token };
      // The server can quote what it was sent.
      const secrets = [
        ...environmentSecretValues(opened.environment),
        ...moreSecrets,
        ...captured.secretsOf(opened.id)
      ];
      const message = maskSecrets(reply.message, createSecretFinder(secrets));
      return { kind: 'failed', message, error: reply.error };
    } finally {
      engine.discard([replyId]);
    }
  }

  const clientCredentials = (use: ReadyUse, turn: Turn): Promise<TokenOutcome> =>
    askForToken(
      use,
      [
        ['grant_type', plainText('client_credentials')],
        ['scope', use.filled.scope]
      ],
      turn
    );

  const save = ({ opened, filled }: ReadyUse, token: OAuthToken): Promise<void> =>
    store.save(opened.id, filled.identity, token);

  async function renewed(
    use: ReadyUse,
    refreshToken: string,
    turn: Turn
  ): Promise<TokenOutcome | undefined> {
    const outcome = await askForToken(
      use,
      [
        ['grant_type', plainText('refresh_token')],
        ['refresh_token', secretText(refreshToken, 'refresh token')]
      ],
      turn
    );
    if (outcome.kind === 'failed' && outcome.error === 'invalid_grant') {
      await store.remove(use.opened.id, use.filled.identity);
      return undefined;
    }
    if (outcome.kind !== 'token') return outcome;
    // Without a new one, the old one stays good.
    const token = { ...outcome.token, refreshToken: outcome.token.refreshToken ?? refreshToken };
    await save(use, token);
    return { kind: 'token', token };
  }

  async function currentToken(use: ReadyUse, turn: Turn): Promise<TokenOutcome> {
    const stored = await store.read(use.opened.id, use.filled.identity);
    if (stored && !isExpired(stored, Date.now())) return { kind: 'token', token: stored };
    if (stored?.refreshToken) {
      const outcome = await renewed(use, stored.refreshToken, turn);
      if (outcome) return outcome;
    }
    if (use.auth.grant !== 'client-credentials') return problemsAt([{ kind: 'not-signed-in' }]);
    const outcome = await clientCredentials(use, turn);
    if (outcome.kind === 'token') await save(use, outcome.token);
    return outcome;
  }

  return {
    ask: askForToken,
    askWithClient: clientCredentials,
    current: (use, turn) => lines.enter(lineOf(use), turn.signal, () => currentToken(use, turn)),
    stored: ({ opened, filled }) => store.read(opened.id, filled.identity),
    save: (use, token, signal) => lines.enter(lineOf(use), signal, () => save(use, token)),
    // In line too: a renewal that is running would put its token back.
    forget: use =>
      lines.enter(lineOf(use), undefined, () => store.remove(use.opened.id, use.filled.identity))
  };
}
