import { createHash, randomBytes } from 'node:crypto';
import { errorMessage } from '@shared/utils/errors';
import type { HttpAuth, HttpOAuth2 } from '../shared/collection.types';
import { environmentSecretValues, type HttpEnvironment } from '../shared/environment';
import {
  maskMarked,
  plainText,
  secretNamesIn,
  secretText,
  type MarkedText
} from '../shared/markedText';
import { authorizationUrl, isExpired, type OAuthToken } from '../shared/oauth';
import { allowedOriginsOf, isSafeSignInAddress, secretsToApprove } from '../shared/origins';
import { createSecretFinder, maskSecrets } from '../shared/secretFinder';
import type {
  HttpAnswer,
  HttpSignInOutcome,
  HttpSignInRequest,
  HttpSignInStatus,
  HttpSignInTarget,
  RequestProblem
} from '../shared/send.types';
import { fillProblemText } from '../shared/fillProblemText';
import { valueProblems } from '../shared/valueRules';
import { createVariableScope } from '../shared/variables';
import type { CapturedValues } from './capturedValues';
import { Conversations, type Turn } from './conversations';
import type { OpenEnvironment, RememberOrigin } from './exchange';
import { listenForCallback, readCallbackAddress } from './oauthCallback';
import {
  problemsAt,
  readyUse,
  type ReadyUse,
  type SignInUse,
  type TokenOutcome,
  type Tokens
} from './tokens';

export const ACCESS_TOKEN = 'access token';

export interface SignInDeps {
  tokens: Tokens;
  captured: Pick<CapturedValues, 'valuesOf' | 'secretsOf'>;
  openEnvironment(id: string): Promise<HttpEnvironment>;
  /** What keeps an environment from connecting on this device. */
  problemsOf(opened: OpenEnvironment): RequestProblem[];
  rememberOrigin: RememberOrigin;
  /** Opens a web page in the system's browser. The address can hold secrets: an error must not quote it. */
  openPage(url: string): Promise<void>;
}

export interface SignIns {
  /** A token for a request: the saved one, or a new one if that takes no user. */
  accessToken(use: SignInUse, turn: Turn): Promise<TokenOutcome>;
  start(request: HttpSignInRequest): Promise<HttpSignInOutcome>;
  answer(answer: HttpAnswer): Promise<HttpSignInOutcome>;
  cancel(signInId: string): void;
  cancelAll(): void;
  status(target: HttpSignInTarget): Promise<HttpSignInStatus>;
  forget(target: HttpSignInTarget): Promise<void>;
}

const randomText = (): string => randomBytes(32).toString('base64url');

/** The sign-in a request uses: its own, or the environment's. */
export const effectiveAuth = (
  auth: HttpAuth | undefined,
  environment: HttpEnvironment | undefined
): HttpAuth | undefined => (!auth || auth.kind === 'inherit' ? environment?.auth : auth);

export function createSignIns(deps: SignInDeps): SignIns {
  const { tokens } = deps;
  const signIns = new Conversations<HttpSignInOutcome>();

  /** The user signs in with the provider, whose page comes back to this device with a code. */
  async function signInWithBrowser(use: ReadyUse, turn: Turn): Promise<TokenOutcome> {
    const { auth, opened, scope } = use;
    const address = readCallbackAddress(auth.redirectUrl);
    if (!address) return problemsAt([{ kind: 'invalid-redirect-address' }]);
    const state = randomText();
    const verifier = randomText();
    const callback = await listenForCallback(address, state, turn.signal);
    try {
      const { redirectUrl } = callback;
      const codeChallenge = createHash('sha256').update(verifier).digest('base64url');
      const page = authorizationUrl(auth, scope, { state, codeChallenge, redirectUrl });
      if (!page.ok) return problemsAt(page.problems);
      const { url, origin } = page.value;
      if (!isSafeSignInAddress(url.text)) return problemsAt([{ kind: 'unsafe-sign-in-address' }]);
      if (!(await mayOpen(url, origin, opened, turn))) {
        return { kind: 'failed', message: 'Stopped: the sign-in page was not opened.' };
      }
      await deps.openPage(url.text);
      const result = await callback.wait();
      if (!result.ok) {
        // The provider can quote what was in the address.
        const findSecrets = createSecretFinder([
          ...environmentSecretValues(opened.environment),
          ...deps.captured.secretsOf(opened.id)
        ]);
        return { kind: 'failed', message: maskSecrets(result.message, findSecrets) };
      }
      return await tokens.ask(
        use,
        [
          ['grant_type', plainText('authorization_code')],
          ['code', secretText(result.code, 'sign-in code')],
          ['redirect_uri', plainText(redirectUrl)],
          ['code_verifier', secretText(verifier, 'sign-in code')]
        ],
        turn
      );
    } finally {
      callback.close();
    }
  }

  /** The browser keeps addresses in its history, and the page's owner reads them. */
  async function mayOpen(
    url: MarkedText,
    origin: string,
    opened: OpenEnvironment,
    turn: Turn
  ): Promise<boolean> {
    const allowedOrigins = allowedOriginsOf(opened.environment);
    const secrets = secretsToApprove(origin, secretNamesIn(url), { allowedOrigins });
    if (secrets.length === 0) return true;
    const canRemember = url.secrets.every(({ start }) => start >= origin.length);
    const shown = canRemember ? origin : maskMarked(url);
    const { isAllowed, shouldRemember } = await turn.ask({
      origin: shown,
      secrets,
      sendsFiles: false,
      isRedirect: false,
      isSignIn: true,
      canRemember
    });
    if (isAllowed && shouldRemember && canRemember) await deps.rememberOrigin(opened, origin);
    return isAllowed;
  }

  async function open({ environmentId, auth, collectionVariables, values }: HttpSignInTarget) {
    const environment = environmentId ? await deps.openEnvironment(environmentId) : undefined;
    const used = effectiveAuth(auth, environment);
    if (used?.kind !== 'oauth2') throw new Error('This sign-in is not OAuth 2.0.');
    const [wrong] = valueProblems(values, environment);
    if (wrong) throw new Error(fillProblemText(wrong));
    const scope = createVariableScope({
      values,
      captured: environmentId ? deps.captured.valuesOf(environmentId) : undefined,
      environment,
      collection: { variables: collectionVariables }
    });
    const opened = environmentId && environment ? { id: environmentId, environment } : undefined;
    return { auth: used, opened, scope };
  }

  const statusOf = (auth: HttpOAuth2, token: OAuthToken | undefined): HttpSignInStatus => {
    const renewsItself = auth.grant === 'client-credentials' || token?.refreshToken !== undefined;
    const isSignedIn = token !== undefined && (renewsItself || !isExpired(token, Date.now()));
    return { isSignedIn, expiresAt: token?.expiresAt, renewsItself };
  };

  async function signIn(request: HttpSignInRequest, turn: Turn): Promise<HttpSignInOutcome> {
    const checked = readyUse(await open(request));
    if (!checked.ok) return problemsAt(checked.problems);
    const { use } = checked;
    const problems = deps.problemsOf(use.opened);
    if (problems.length > 0) return { kind: 'problems', problems };
    const isInBrowser = use.auth.grant === 'authorization-code';
    const outcome = await (isInBrowser
      ? signInWithBrowser(use, turn)
      : tokens.askWithClient(use, turn));
    turn.signal.throwIfAborted();
    if (outcome.kind === 'failed') return { kind: 'failed', message: outcome.message };
    if (outcome.kind !== 'token') return outcome;
    // Not while the browser is open: requests must not wait for the user.
    await tokens.save(use, outcome.token, turn.signal);
    return { kind: 'signed-in', status: statusOf(use.auth, outcome.token) };
  }

  return {
    async accessToken(use, turn) {
      const checked = readyUse(use);
      if (!checked.ok) return problemsAt(checked.problems);
      return tokens.current(checked.use, turn);
    },

    start: request =>
      signIns.start(request.signInId, async turn => {
        try {
          return await signIn(request, turn);
        } catch (err) {
          if (turn.signal.aborted) return { kind: 'cancelled' };
          return { kind: 'failed', message: errorMessage(err) };
        }
      }),
    answer: async ({ sendId, ...answer }) => signIns.answer(sendId, answer),
    cancel: signInId => signIns.cancel(signInId),
    cancelAll: () => signIns.cancelAll(),

    async status(target) {
      const checked = readyUse(await open(target));
      if (!checked.ok) return { isSignedIn: false, renewsItself: false };
      return statusOf(checked.use.auth, await tokens.stored(checked.use));
    },

    async forget(target) {
      const checked = readyUse(await open(target));
      if (checked.ok) await tokens.forget(checked.use);
    }
  };
}
