import type { SecureContext } from 'node:tls';
import { errorMessage } from '@shared/utils/errors';
import { maskHeader, type OutgoingHeader } from '@ext/http/shared/headers';
import { maskMarked, plainText, secretNamesIn } from '@ext/http/shared/markedText';
import {
  originOf,
  secretsToApprove,
  type OriginApproval,
  type OriginTrust
} from '@ext/http/shared/origins';
import {
  decideRedirect,
  type HopRequest,
  type RedirectDecision,
  type RedirectStop
} from '@ext/http/shared/redirects';
import { createSecretFinder, maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';
import type {
  HttpAsk,
  HttpBodyProblem,
  HttpHop,
  HttpReply,
  HttpSendOutcome,
  ShownHeader
} from '@ext/http/shared/send.types';
import type { BodyStore, StoredBody } from './bodyStore';
import { contentKindOf } from './contentKind';
import { ACCEPTED_ENCODINGS, decodeBody } from './decodeBody';
import { HopError, performHop, TimeoutError, type HopResult, type ReplyHead } from './hop';
import { longestSecretBytes } from './maskedPart';
import type { EngineRequest } from './protocol';
import type { RequestQueue } from './requestQueue';

const FIRST_PART_BYTES = 1024 * 1024;
/** Enough of a body to tell text from anything else. */
const SNIFFED_BYTES = 4096;

export interface SendDeps {
  bodies: BodyStore;
  queue: RequestQueue;
  secureContext(): SecureContext;
}

export interface SendControl {
  signal: AbortSignal;
  /** Resolves to whether the user agreed. */
  ask(question: HttpAsk): Promise<boolean>;
}

interface KeptBody {
  replyId: string;
  body: Omit<HttpReply['body'], 'firstPart'>;
}

type HopEnd =
  | { decision: Extract<RedirectDecision, { kind: 'follow' | 'ask' }> }
  | { decision: undefined; stopped?: RedirectStop; kept: KeptBody };

/** The headers of one hop: the request's own, then what the engine adds. */
function sentHeaders(hop: HopRequest, body: string | undefined, userAgent: string) {
  const has = new Set(hop.headers.map(({ name }) => name.toLowerCase()));
  const added: [string, string][] = [
    ['Host', new URL(hop.url.text).host],
    ['User-Agent', userAgent],
    ['Accept', '*/*'],
    ['Accept-Encoding', ACCEPTED_ENCODINGS]
  ];
  if (body !== undefined) added.push(['Content-Length', String(Buffer.byteLength(body))]);
  // Without a body, a server that waits for one is told there is none.
  else if (['POST', 'PUT', 'PATCH'].includes(hop.method)) added.push(['Content-Length', '0']);
  return [
    ...hop.headers,
    ...added
      .filter(([name]) => !has.has(name.toLowerCase()))
      .map(([name, value]): OutgoingHeader => ({ name, value: plainText(value) }))
  ];
}

function shownHeaders(rawHeaders: readonly string[], findSecrets: SecretFinder): ShownHeader[] {
  const headers: ShownHeader[] = [];
  for (let index = 0; index + 1 < rawHeaders.length; index += 2) {
    headers.push({
      name: rawHeaders[index],
      value: maskSecrets(rawHeaders[index + 1], findSecrets)
    });
  }
  return headers;
}

const hasNoBody = (method: string, status: number): boolean =>
  method.toUpperCase() === 'HEAD' || status === 204 || status === 304;

/** Sends a request, follows its redirects, and keeps the body of the reply. */
export async function sendRequest(
  { request, connection, allowedOrigins, secrets, maxBodyBytes, userAgent }: EngineRequest,
  { bodies, queue, secureContext }: SendDeps,
  { signal, ask }: SendControl
): Promise<HttpSendOutcome> {
  const findSecrets = createSecretFinder(secrets);
  const approvals: OriginApproval[] = [];
  const trust: OriginTrust = { allowedOrigins: new Set(allowedOrigins), approvals };
  const hops: HttpHop[] = [];
  const failed = (message: string): HttpSendOutcome => ({
    kind: 'failed',
    message: maskSecrets(message, findSecrets),
    hops
  });

  /** Asks, and notes a yes. Resolves to whether to go on. */
  async function approve(question: Omit<HttpAsk, 'canRemember'>): Promise<boolean> {
    const { origin, secrets: names, sendsFiles } = question;
    // A redirect can put a secret in the host.
    const shown = maskSecrets(origin, findSecrets);
    if (!(await ask({ ...question, origin: shown, canRemember: shown === origin }))) return false;
    approvals.push({ origin, secrets: names, includesFiles: sendsFiles });
    return true;
  }

  const declined = ({ origin }: Pick<HttpAsk, 'origin'>): HttpSendOutcome =>
    failed(`Stopped: nothing was sent to ${origin}.`);

  async function keepBody(
    head: ReplyHead,
    source: AsyncIterable<Buffer>,
    method: string,
    hopSignal: AbortSignal
  ): Promise<KeptBody> {
    const { replyId, writer } = await bodies.create();
    let size = 0;
    let start = Buffer.alloc(0);
    let problem: HttpBodyProblem | undefined;
    try {
      const { chunks, unknownEncoding } = hasNoBody(method, head.status)
        ? { chunks: source }
        : decodeBody(source, head.headers['content-encoding']);
      if (unknownEncoding) problem = { kind: 'unknown-encoding', encoding: unknownEncoding };
      try {
        for await (const chunk of chunks) {
          const kept = chunk.subarray(0, maxBodyBytes - size);
          if (start.length < SNIFFED_BYTES) start = Buffer.concat([start, kept]);
          await writer.write(kept);
          size += kept.length;
          if (kept.length < chunk.length) {
            problem = { kind: 'too-large', limit: maxBodyBytes };
            break;
          }
        }
      } catch (err) {
        signal.throwIfAborted();
        const cause: unknown = hopSignal.aborted ? hopSignal.reason : err;
        problem = {
          kind: 'incomplete',
          message:
            cause instanceof TimeoutError
              ? cause.message
              : maskSecrets(
                  `The body could not be read to its end: ${errorMessage(cause)}`,
                  findSecrets
                )
        };
      }
      signal.throwIfAborted();
      await writer.close();
    } catch (err) {
      await bodies.abandon(replyId, writer);
      throw err;
    }
    const contentType = head.headers['content-type'];
    const kind = contentKindOf(contentType, start.subarray(0, SNIFFED_BYTES));
    const stored: StoredBody = {
      ...kind,
      size,
      findSecrets,
      longestSecret: longestSecretBytes(secrets)
    };
    await bodies.keep(replyId, stored);
    return { replyId, body: { size, isText: kind.isText, contentType, problem } };
  }

  let hop: HopRequest = {
    method: request.method,
    url: request.url,
    headers: request.headers,
    body: request.body && { secrets: secretNamesIn(request.body), hasFiles: false },
    usesClientCertificate: false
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

  let droppedHeaders: string[] = [];
  for (;;) {
    const current = hop;
    const body = current.body && request.body?.text;
    const headers = sentHeaders(current, body, userAgent);
    const shown: HttpHop = {
      method: current.method,
      url: maskMarked(current.url),
      headers: headers.map(maskHeader),
      droppedHeaders,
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
            findSecrets
          })
        : { kind: 'final' };

    const queuedAt = performance.now();
    const leave = await queue.enter(originOf(current.url.text) ?? '', signal);
    const queued = performance.now() - queuedAt;
    let result: HopResult<HopEnd>;
    try {
      result = await performHop<HopEnd>(
        {
          method: current.method,
          url: current.url,
          headers,
          body,
          timeoutMs: connection.timeoutMs,
          secureContext,
          signal
        },
        async (head, source, hopSignal) => {
          const decision = decide(head);
          if (decision.kind === 'follow' || decision.kind === 'ask') return { decision };
          return {
            decision: undefined,
            stopped: decision.kind === 'stop' ? decision.reason : undefined,
            kept: await keepBody(head, source, current.method, hopSignal)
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
      const { replyId, body: replyBody } = value.kept;
      const firstPart =
        replyBody.isText && replyBody.size > 0
          ? await bodies.readText(replyId, 0, FIRST_PART_BYTES)
          : undefined;
      return {
        kind: 'reply',
        reply: {
          replyId,
          status: head.status,
          statusText: maskSecrets(head.statusText, findSecrets),
          httpVersion: head.httpVersion,
          headers: shownHeaders(head.rawHeaders, findSecrets),
          tls: head.tls,
          hops,
          timings: shown.timings,
          body: { ...replyBody, firstPart },
          stoppedRedirect: value.stopped
        }
      };
    }

    let decision: RedirectDecision = value.decision;
    while (decision.kind === 'ask') {
      const { origin, secrets: asked, sendsFiles } = decision;
      const question = { origin, secrets: asked, sendsFiles, isRedirect: true };
      if (!(await approve(question))) return declined(question);
      decision = decide(head);
    }
    if (decision.kind !== 'follow') return failed('The redirect could not be followed.');
    droppedHeaders = decision.droppedHeaders;
    hop = decision.request;
  }
}
