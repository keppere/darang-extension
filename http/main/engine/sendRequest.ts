import { errorMessage } from '@shared/utils/errors';
import { maskHeader, type OutgoingHeader } from '@ext/http/shared/headers';
import { maskMarked, secretNamesIn } from '@ext/http/shared/markedText';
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
import { placeOfSignature } from '@ext/http/shared/signing';
import { maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';
import {
  totalTimeOf,
  type HttpAsk,
  type HttpHop,
  type HttpReply,
  type HttpTlsInfo,
  type ShownHeader
} from '@ext/http/shared/send.types';
import type { BodyStore } from './bodyStore';
import { ACCEPTED_ENCODINGS } from './decodeBody';
import { HopSigner, type SignedHop } from './hopSigner';
import { HopError, performHop, type HopControl, type HopResult, type ReplyHead } from './hop';
import { openNetwork } from './network';
import { headersAsTheyCame, inspectReply } from './inspectReply';
import { KnownSecrets } from './knownSecrets';
import type { EngineOutcome, EngineRequest } from './protocol';
import { handshakeOf, type Handshake } from './live/handshake';
import { TOO_MANY_OPEN, type LiveDesk } from './live/liveDesk';
import { followSocket, followStream, isEventStream, type LiveOptions } from './live/liveReply';
import { keepBody, type KeepOptions, type KeptBody } from './replyBody';
import { openBody, type OpenedBody } from './requestBody';
import type { LiveEnd } from '@ext/http/shared/live.types';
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
  live: LiveDesk;
}

export interface SendControl {
  /** Of the send. */
  id: string;
  signal: AbortSignal;
  /** Resolves to whether the user agreed. */
  ask(question: HttpAsk): Promise<boolean>;
}

type HopEnd =
  | { decision: Extract<RedirectDecision, { kind: 'follow' | 'ask' }> }
  /** The server wants another answer first: the hop is sent again. */
  | { decision: undefined; isChallenged: true }
  | { decision: undefined; stopped?: RedirectStop; kept: KeptBody; live?: LiveEnd };

/** Every `WWW-Authenticate` of a reply. A server can send one for each algorithm it knows. */
const challengesOf = ({ rawHeaders }: ReplyHead): string[] =>
  rawHeaders.filter(
    (_, index) => index % 2 === 1 && rawHeaders[index - 1].toLowerCase() === 'www-authenticate'
  );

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

const hideInHop = (hop: HttpHop, { hide }: KnownSecrets): HttpHop => ({
  ...hop,
  url: hide(hop.url),
  headers: hop.headers.map(({ name, value }) => ({ name, value: hide(value) }))
});

/** It was worded before the values of the reply were taken. */
const hideInProblem = (
  { problem, ...body }: HttpReply['body'],
  { hide }: KnownSecrets
): HttpReply['body'] => {
  if (problem?.kind === 'incomplete') problem = { ...problem, message: hide(problem.message) };
  if (problem?.kind === 'unknown-encoding') {
    problem = { ...problem, encoding: hide(problem.encoding) };
  }
  return { ...body, problem };
};

/** A server can choose the name in its certificate too. */
const shownTls = (tls: HttpTlsInfo, findSecrets: SecretFinder): HttpTlsInfo => ({
  ...tls,
  subject: maskSecrets(tls.subject, findSecrets),
  issuer: maskSecrets(tls.issuer, findSecrets)
});

const MAX_READ_AWAY = 1024 * 1024;

/** A connection can be used again once the reply on it was read. One without end is not worth it. */
async function readAway(body: AsyncIterable<Buffer>): Promise<void> {
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_READ_AWAY) return;
  }
}

/** Keeps the body of a final reply. A connection that lives on is followed to its end. */
async function keepReply(
  { head, source, hop }: { head: ReplyHead; source: AsyncIterable<Buffer>; hop: HopControl },
  handshake: Handshake | undefined,
  keep: KeepOptions,
  following: LiveOptions & { isWatched: boolean }
): Promise<{ kept: KeptBody; live?: LiveEnd }> {
  if (handshake && hop.upgraded) {
    return followSocket(head, hop.upgraded, handshake.accept(head), keep, following);
  }
  const showsEvents =
    !handshake &&
    following.isWatched &&
    keep.downloadTo === undefined &&
    keep.method.toUpperCase() !== 'HEAD' &&
    isEventStream(head) &&
    // Then it is read like any other reply, within the time limit.
    !following.desk.isFull;
  return showsEvents
    ? followStream(head, source, keep, following)
    : { kept: await keepBody(head, source, keep) };
}

/** Said before the server hears of the connection. */
const tooManyOpen = ({ socket }: EngineRequest['request'], live: LiveDesk): string | undefined =>
  socket && live.isFull ? TOO_MANY_OPEN : undefined;

/** A live connection lasted as long as the user liked. */
const timeToCheck = (hops: readonly HttpHop[], live: LiveEnd | undefined): number =>
  totalTimeOf(hops) - (live ? (hops.at(-1)?.timings.download ?? 0) : 0);

interface FinalReply {
  head: ReplyHead;
  hops: HttpHop[];
  secrets: KnownSecrets;
  value: Extract<HopEnd, { kept: KeptBody }>;
  inspected: ReturnType<ReturnType<typeof inspectReply>['end']>;
}

function finalReply(
  { head, hops, secrets, value, inspected }: FinalReply,
  givesHeaders: boolean | undefined
): EngineOutcome {
  const { capturedValues, ...found } = inspected;
  return {
    kind: 'reply',
    capturedValues,
    rawHeaders: givesHeaders ? headersAsTheyCame(head) : undefined,
    reply: {
      ...found,
      ...value.kept,
      live: value.live,
      body: hideInProblem(value.kept.body, secrets),
      status: head.status,
      statusText: secrets.hide(head.statusText),
      httpVersion: head.httpVersion,
      headers: shownHeaders(head.rawHeaders, secrets.find),
      tls: head.tls && shownTls(head.tls, secrets.find),
      // What was captured from the reply can be in what was sent, too.
      hops: capturedValues ? hops.map(sent => hideInHop(sent, secrets)) : hops,
      timings: hops.at(-1)?.timings ?? { total: 0 },
      stoppedRedirect: value.stopped
    }
  };
}

/** Sends a request, follows its redirects, and keeps the body of the reply. */
export async function sendRequest(
  sending: EngineRequest,
  deps: SendDeps,
  control: SendControl
): Promise<EngineOutcome> {
  const secrets = new KnownSecrets(sending.secrets);
  const hops: HttpHop[] = [];
  const { signing } = sending.request;
  const signer = signing && new HopSigner(signing, secrets);
  try {
    return await exchange(sending, deps, control, { secrets, hops, signer });
  } catch (err) {
    control.signal.throwIfAborted();
    return { kind: 'failed', message: secrets.hide(errorMessage(err)), hops };
  } finally {
    signer?.close();
  }
}

async function exchange(
  sending: EngineRequest,
  { bodies, queue, trust: trustedRoots, tunnels, jarOf, live }: SendDeps,
  { id, signal, ask }: SendControl,
  { secrets, hops, signer }: { secrets: KnownSecrets; hops: HttpHop[]; signer?: HopSigner }
): Promise<EngineOutcome> {
  const { request, connection, allowedOrigins, cookieJarId, userAgent } = sending;
  const approvals: OriginApproval[] = [];
  const trust: OriginTrust = { allowedOrigins: new Set(allowedOrigins), approvals };
  const failed = (message: string): EngineOutcome => ({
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

  const declined = ({ origin }: Pick<HttpAsk, 'origin'>): EngineOutcome =>
    failed(`Stopped: nothing was sent to ${origin}.`);

  const { route } = connection.network;
  /** Asked before any question to the user: there is no point in allowing what cannot be sent. */
  const refusalOf = (origin: string): string | undefined =>
    route && routeRefusal(route, connection.baseOrigin, origin);
  const refusal = tooManyOpen(request, live) ?? refusalOf(request.origin);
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
    mayHold: sending.mayHold,
    // It tells who the user is, so it goes only where the environment's secrets may.
    usesClientCertificate:
      connection.network.clientCertificate !== undefined && allowedOrigins.includes(request.origin),
    signature: request.signing && placeOfSignature(request.signing.signer)
  };
  const names = [
    ...secretNamesIn(hop.url, ...hop.headers.map(({ value }) => value)),
    ...(hop.body?.secrets ?? []),
    ...(request.signing?.secrets ?? []),
    ...(sending.mayHold ?? [])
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

  const inspection = inspectReply(sending, secrets);
  const visited: string[] = [];
  let droppedHeaders: string[] = [];
  for (;;) {
    const current = hop;
    // For each hop anew: the user can clear the cookies while a question waits.
    const jar = cookieJarId === undefined ? undefined : jarOf(cookieJarId);
    const wholeBody = current.body && request.body && (await openBody(request.body));
    const cookies = jar?.headerFor({
      url: current.url.text,
      method: current.method,
      redirectedFrom: visited,
      now: Date.now()
    });
    const signed: SignedHop =
      signer && current.signature
        ? await signer.sign(
            { ...current, body: wholeBody, pieces: current.body && request.body },
            signal
          )
        : current;
    const body = signed.leavesOutBody ? undefined : wholeBody;
    const plain = sentHeaders({ ...current, ...signed }, body, cookies, userAgent, secrets.find);
    const handshake = request.socket && handshakeOf(plain, request.socket.protocols);
    const headers = handshake?.headers ?? plain;
    const shown: HttpHop = {
      method: current.method,
      url: maskMarked(signed.url),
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
            location: request.socket
              ? head.headers.location?.replace(/^ws(s?):/i, 'http$1:')
              : head.headers.location,
            redirectCount: visited.length,
            trust,
            allowsInsecureRedirect: connection.network.allowsInsecureRedirect,
            staysAtOrigin: sending.staysAtOrigin,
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
          url: signed.url,
          headers,
          body,
          timeoutMs: connection.timeoutMs,
          network,
          usesClientCertificate: current.usesClientCertificate,
          kept: current.signature && signer?.connection,
          upgrades: handshake !== undefined,
          signal,
          onRoute: name => (shown.route = name)
        },
        async (head, source, hop) => {
          jar?.store(head.headers['set-cookie'] ?? [], current.url.text, Date.now());
          if (current.signature && signer?.sendsAgain(head.status, challengesOf(head))) {
            if (signer.connection) await readAway(source);
            return { decision: undefined, isChallenged: true };
          }
          const decision = decide(head);
          if (decision.kind === 'follow' || decision.kind === 'ask') return { decision };
          const keep: KeepOptions = {
            bodies,
            method: current.method,
            maxBodyBytes: sending.maxBodyBytes,
            isInMemory: sending.keepsBodyInMemory ?? false,
            downloadTo: head.status >= 200 && head.status < 300 ? sending.downloadTo : undefined,
            secrets,
            onReceived: received => inspection.look(head, received),
            signal,
            hop
          };
          const origin = originOf(current.url.text) ?? '';
          const kept = await keepReply({ head, source, hop }, handshake, keep, {
            isWatched: sending.isWatched ?? false,
            id,
            desk: live,
            secrets,
            origin,
            leaveQueue: leave,
            unapproved: names => secretsToApprove(origin, names, trust),
            approve: names => void approvals.push({ origin, secrets: names })
          });
          return {
            decision: undefined,
            stopped: decision.kind === 'stop' ? decision.reason : undefined,
            ...kept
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
    if ('isChallenged' in value) {
      droppedHeaders = [];
      continue;
    }
    if (value.decision === undefined) {
      const inspected = inspection.end(head, timeToCheck(hops, value.live));
      return finalReply({ head, hops, secrets, value, inspected }, sending.givesHeaders);
    }

    // Before a question that can wait for long: it would hold a connection nothing uses again.
    signer?.startHop();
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
