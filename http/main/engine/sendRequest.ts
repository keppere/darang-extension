import { errorMessage } from '@shared/utils/errors';
import { maskHeader, type OutgoingHeader } from '@ext/http/shared/headers';
import { maskMarked, secretNamesIn, type MarkedText } from '@ext/http/shared/markedText';
import type { SecretValue } from '@ext/http/shared/environment';
import {
  originOf,
  secretsToApprove,
  type OriginApproval,
  type OriginTrust
} from '@ext/http/shared/origins';
import { textsOf } from '@ext/http/shared/requestBody';
import { routeRefusal } from '@ext/http/shared/route';
import {
  decideRedirect,
  type HopRequest,
  type RedirectDecision,
  type RedirectStop
} from '@ext/http/shared/redirects';
import { createSecretFinder, maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';
import type {
  HttpAsk,
  HttpHop,
  HttpTlsInfo,
  HttpSendOutcome,
  ShownHeader
} from '@ext/http/shared/send.types';
import type { BodyStore } from './bodyStore';
import { ACCEPTED_ENCODINGS } from './decodeBody';
import { HopError, performHop, type HopResult, type ReplyHead } from './hop';
import { openNetwork } from './network';
import type { EngineRequest } from './protocol';
import { keepBody, type KeptBody } from './replyBody';
import { openBody, type OpenedBody } from './requestBody';
import type { CookieJar } from '@ext/http/shared/cookieJar';
import type { RequestQueue } from './requestQueue';
import type { Trust } from './secureContext';
import type { TunnelClient } from './tunnels';

export interface SendDeps {
  bodies: BodyStore;
  queue: RequestQueue;
  trust: Trust;
  tunnels: Pick<TunnelClient, 'open'>;
  jarOf(id: string): CookieJar;
}

export interface SendControl {
  signal: AbortSignal;
  /** Resolves to whether the user agreed. */
  ask(question: HttpAsk): Promise<boolean>;
}

type HopEnd =
  | { decision: Extract<RedirectDecision, { kind: 'follow' | 'ask' }> }
  | { decision: undefined; stopped?: RedirectStop; kept: KeptBody };

const hostOf = (url: string): string => new URL(url).host;

/** The headers of one hop: the request's own, then what the engine adds. A `Cookie` the user wrote replaces the jar's. */
function sentHeaders(
  hop: HopRequest,
  body: OpenedBody | undefined,
  cookies: string | undefined,
  userAgent: string,
  findSecrets: SecretFinder
): OutgoingHeader[] {
  const has = new Set(hop.headers.map(({ name }) => name.toLowerCase()));
  const added: [string, string][] = [
    ['Host', hostOf(hop.url.text)],
    ['User-Agent', userAgent],
    ['Accept', '*/*'],
    ['Accept-Encoding', ACCEPTED_ENCODINGS]
  ];
  if (cookies !== undefined) added.push(['Cookie', cookies]);
  if (body !== undefined) added.push(['Content-Length', String(body.size)]);
  // Without a body, a server that waits for one is told there is none.
  else if (['POST', 'PUT', 'PATCH'].includes(hop.method.toUpperCase()))
    added.push(['Content-Length', '0']);
  return [
    ...hop.headers,
    ...added
      .filter(([name]) => !has.has(name.toLowerCase()))
      .map(([name, value]): OutgoingHeader => ({ name, value: findSecrets(value) }))
  ];
}

function shownHeaders(rawHeaders: readonly string[], findSecrets: SecretFinder): ShownHeader[] {
  const headers: ShownHeader[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    headers.push({
      name: maskSecrets(rawHeaders[index], findSecrets),
      value: maskSecrets(rawHeaders[index + 1], findSecrets)
    });
  }
  return headers;
}

/** A server can choose the name in its certificate too. */
const shownTls = (tls: HttpTlsInfo, findSecrets: SecretFinder): HttpTlsInfo => ({
  ...tls,
  subject: maskSecrets(tls.subject, findSecrets),
  issuer: maskSecrets(tls.issuer, findSecrets)
});

/**
 * The secrets of one send in all the forms it meets. A redirect can put one in a host, which parsing lower-cases: from
 * then on that form counts as the secret too, in every header, error and body.
 */
class KnownSecrets {
  readonly values: SecretValue[];
  find: SecretFinder;

  constructor(secrets: readonly SecretValue[]) {
    this.values = [...secrets];
    this.find = createSecretFinder(this.values);
  }

  readonly hide = (text: string): string => maskSecrets(text, this.find);

  learnHost({ text, secrets }: MarkedText): void {
    const host = new URL(text).hostname;
    const hostStart = text.indexOf('://') + 3;
    const hostEnd = hostStart + host.length;
    const inHost = secrets.filter(({ start, end }) => start < hostEnd && end > hostStart);
    const names = new Set(inHost.flatMap(span => span.names));
    const forms = [
      ...inHost.map(({ start, end, names: [name] }) => ({
        name,
        value: text.slice(Math.max(start, hostStart), Math.min(end, hostEnd))
      })),
      // Without the rest of the host, a server that repeats it gives it away as well.
      ...this.values
        .filter(({ name }) => names.has(name))
        .map(({ name, value }) => ({ name, value: value.toLowerCase() }))
        .filter(({ value }) => value !== '' && host.includes(value))
    ].filter(({ value }) => !this.values.some(known => known.value === value));
    if (forms.length === 0) return;
    this.values.push(...forms);
    this.find = createSecretFinder(this.values);
  }
}

/** Sends a request, follows its redirects, and keeps the body of the reply. */
export async function sendRequest(
  sending: EngineRequest,
  deps: SendDeps,
  control: SendControl
): Promise<HttpSendOutcome> {
  const secrets = new KnownSecrets(sending.secrets);
  const hops: HttpHop[] = [];
  try {
    return await exchange(sending, deps, control, secrets, hops);
  } catch (err) {
    control.signal.throwIfAborted();
    return { kind: 'failed', message: secrets.hide(errorMessage(err)), hops };
  }
}

async function exchange(
  sending: EngineRequest,
  { bodies, queue, trust: trustedRoots, tunnels, jarOf }: SendDeps,
  { signal, ask }: SendControl,
  secrets: KnownSecrets,
  hops: HttpHop[]
): Promise<HttpSendOutcome> {
  const { request, connection, allowedOrigins, cookieJarId, userAgent } = sending;
  const approvals: OriginApproval[] = [];
  const trust: OriginTrust = { allowedOrigins: new Set(allowedOrigins), approvals };
  const failed = (message: string): HttpSendOutcome => ({
    kind: 'failed',
    message: secrets.hide(message),
    hops
  });

  /** Asks, and notes a yes. Resolves to whether to go on. */
  async function approve(question: Omit<HttpAsk, 'canRemember'>): Promise<boolean> {
    const { origin, secrets: names, sendsFiles } = question;
    const shown = secrets.hide(origin);
    if (!(await ask({ ...question, origin: shown, canRemember: shown === origin }))) return false;
    approvals.push({ origin, secrets: names, includesFiles: sendsFiles });
    return true;
  }

  const declined = ({ origin }: Pick<HttpAsk, 'origin'>): HttpSendOutcome =>
    failed(`Stopped: nothing was sent to ${origin}.`);

  const { route } = connection.network;
  /** Asked before any question to the user: there is no point in allowing what cannot be sent. */
  const refusalOf = (origin: string): string | undefined =>
    route && routeRefusal(route, connection.baseOrigin, origin);
  const refusal = refusalOf(request.origin);
  if (refusal) return failed(refusal);

  const network = await openNetwork(connection.network, trustedRoots, tunnels);
  let hop: HopRequest = {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: request.body && {
      secrets: secretNamesIn(...textsOf(request.body)),
      hasFiles: request.body.some(({ kind }) => kind === 'file')
    },
    // It tells who the user is, so it goes only where the environment's secrets may.
    usesClientCertificate:
      connection.network.clientCertificate !== undefined && allowedOrigins.includes(request.origin)
  };
  const names = [
    ...secretNamesIn(hop.url, ...hop.headers.map(({ value }) => value)),
    ...(hop.body?.secrets ?? [])
  ];
  const unapproved = secretsToApprove(request.origin, [...new Set(names)], trust);
  if (unapproved.length > 0) {
    const question = {
      origin: request.origin,
      secrets: unapproved,
      sendsFiles: false,
      isRedirect: false
    };
    if (!(await approve(question))) return declined(question);
  }

  const visited: string[] = [];
  let droppedHeaders: string[] = [];
  for (;;) {
    const current = hop;
    // For each hop anew: the user can clear the cookies while a question waits.
    const jar = cookieJarId === undefined ? undefined : jarOf(cookieJarId);
    const body = current.body && request.body && (await openBody(request.body));
    const cookies = jar?.headerFor({
      url: current.url.text,
      method: current.method,
      redirectedFrom: visited,
      now: Date.now()
    });
    const headers = sentHeaders(current, body, cookies, userAgent, secrets.find);
    const shown: HttpHop = {
      method: current.method,
      url: maskMarked(current.url),
      headers: headers.map(maskHeader),
      droppedHeaders,
      proxy: network.proxyFor(new URL(current.url.text))?.url.host,
      timings: { total: 0 }
    };
    hops.push(shown);
    const decide = (head: Pick<ReplyHead, 'status' | 'headers'>): RedirectDecision =>
      connection.followsRedirects
        ? decideRedirect({
            request: current,
            status: head.status,
            location: head.headers.location,
            redirectCount: hops.length - 1,
            trust,
            allowsInsecureRedirect: connection.network.allowsInsecureRedirect,
            staysAtTrustedOrigins: sending.staysAtTrustedOrigins,
            findSecrets: secrets.find
          })
        : { kind: 'final' };

    const queuedAt = performance.now();
    const leave = await queue.enter(originOf(current.url.text) ?? '', signal);
    const waited = performance.now() - queuedAt;
    // Less is the time it takes to be let through at once.
    const queued = waited < 1 ? undefined : waited;
    let result: HopResult<HopEnd>;
    try {
      result = await performHop<HopEnd>(
        {
          method: current.method,
          url: current.url,
          headers,
          body,
          timeoutMs: connection.timeoutMs,
          network,
          usesClientCertificate: current.usesClientCertificate,
          signal,
          onRoute: name => (shown.route = name)
        },
        async (head, source, hop) => {
          jar?.store(head.headers['set-cookie'] ?? [], current.url.text, Date.now());
          const decision = decide(head);
          if (decision.kind === 'follow' || decision.kind === 'ask') return { decision };
          return {
            decision: undefined,
            stopped: decision.kind === 'stop' ? decision.reason : undefined,
            kept: await keepBody(head, source, {
              bodies,
              method: current.method,
              maxBodyBytes: sending.maxBodyBytes,
              isInMemory: sending.keepsBodyInMemory ?? false,
              downloadTo: head.status >= 200 && head.status < 300 ? sending.downloadTo : undefined,
              secrets: secrets.values,
              findSecrets: secrets.find,
              signal,
              hop
            })
          };
        }
      );
    } catch (err) {
      signal.throwIfAborted();
      if (!(err instanceof HopError)) throw err;
      shown.timings = { ...err.timings, queued };
      return failed(err.message);
    } finally {
      leave();
    }

    const { head, timings, value } = result;
    shown.status = head.status;
    shown.timings = { ...timings, queued };
    if (value.decision === undefined) {
      return {
        kind: 'reply',
        reply: {
          ...value.kept,
          status: head.status,
          statusText: secrets.hide(head.statusText),
          httpVersion: head.httpVersion,
          headers: shownHeaders(head.rawHeaders, secrets.find),
          tls: head.tls && shownTls(head.tls, secrets.find),
          hops,
          timings: shown.timings,
          stoppedRedirect: value.stopped
        }
      };
    }

    let decision: RedirectDecision = value.decision;
    const nextUrl = decision.kind === 'ask' ? decision.url : decision.request.url;
    secrets.learnHost(nextUrl);
    const redirectRefusal = refusalOf(originOf(nextUrl.text) ?? '');
    if (redirectRefusal) return failed(redirectRefusal);
    while (decision.kind === 'ask') {
      const { origin, secrets: asked, sendsFiles } = decision;
      const question = { origin, secrets: asked, sendsFiles, isRedirect: true };
      if (!(await approve(question))) return declined(question);
      decision = decide(head);
    }
    if (decision.kind !== 'follow') return failed('The redirect could not be followed.');
    visited.push(current.url.text);
    droppedHeaders = decision.droppedHeaders;
    hop = decision.request;
  }
}
