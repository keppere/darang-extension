import type { LiveEnd, LiveState } from '@ext/http/shared/live.types';
import { LIVE_LIMITS } from '@ext/http/shared/live.types';
import type { MarkedText } from '@ext/http/shared/markedText';
import { maskMarked, secretNamesIn } from '@ext/http/shared/markedText';
import type { HopControl, ReplyHead, Upgraded } from '../hop';
import type { KnownSecrets } from '../knownSecrets';
import { keepBody, type KeepOptions, type KeptBody } from '../replyBody';
import { EventStreamReader } from './eventStream';
import type { LiveDesk, SocketMessageOptions, SocketSent } from './liveDesk';
import { WebSocketSession } from './webSocket';

/** A reply whose connection was live, once it has ended. */
export interface LiveReply {
  kept: KeptBody;
  live: LiveEnd;
}

export interface LiveOptions {
  /** The send. */
  id: string;
  desk: LiveDesk;
  secrets: KnownSecrets;
  /** Gives back the place in the queue: others need not wait for its end. */
  leaveQueue(): void;
  /** Which of these secrets the user has not agreed to send to this server. */
  unapproved(names: readonly string[]): string[];
  /** Notes a yes. */
  approve(names: readonly string[]): void;
  origin: string;
}

const HEX_BYTES = 1024;
const MAX_SECRET = 64 * 1024;

async function* nothing(): AsyncGenerator<Buffer> {}

export const isEventStream = ({ status, headers }: ReplyHead): boolean =>
  status === 200 && /^text\/event-stream\s*(?:;|$)/i.test(headers['content-type'] ?? '');

function goLive({ id, desk, leaveQueue }: LiveOptions, hop: HopControl, ...open: OpenParams) {
  const log = desk.open(id, ...open);
  hop.goLive();
  leaveQueue();
  return log;
}
type OpenParams = [state: LiveState, controls: Parameters<LiveDesk['open']>[2]];

/** Keeps the body of an event stream like any other, and logs its events while they arrive. */
export async function followStream(
  head: ReplyHead,
  source: AsyncIterable<Buffer>,
  keep: KeepOptions,
  options: LiveOptions
): Promise<LiveReply> {
  const { secrets } = options;
  // The log cuts it after masking: a secret must not be cut in two before.
  const reader = new EventStreamReader(LIVE_LIMITS.text + MAX_SECRET);
  let isStopped = false;
  const stop = (): void => {
    isStopped = true;
    keep.hop.cutBody();
  };
  const log = goLive(options, keep.hop, { kind: 'stream' }, { stop });
  const see = (chunk: Uint8Array): void => {
    for (const { event, data, isCut, lastEventId } of reader.read(chunk)) {
      log.add({
        from: 'server',
        kind: 'text',
        text: secrets.hide(data),
        isCut,
        size: Buffer.byteLength(data),
        event: event === 'message' ? undefined : secrets.hide(event),
        eventId: lastEventId === '' ? undefined : secrets.hide(lastEventId)
      });
    }
  };
  const kept = await keepBody(head, source, {
    ...keep,
    follower: {
      see,
      get isStopped() {
        return isStopped;
      }
    }
  });
  const live: LiveEnd = {
    kind: 'stream',
    liveId: options.id,
    endedBy: isStopped ? 'user' : kept.body.problem ? 'loss' : 'server',
    retryMs: reader.retry
  };
  options.desk.end(options.id, kept.replyId);
  // What was captured from the reply is a secret from now on.
  options.desk.hide(kept.replyId, secrets.hide);
  return { kept, live };
}

/** Follows a WebSocket to its end, and gives it as a reply without a body. */
export async function followSocket(
  head: ReplyHead,
  { socket, first }: Upgraded,
  protocol: string | undefined,
  keep: KeepOptions,
  options: LiveOptions
): Promise<LiveReply> {
  const { id, desk, secrets, origin, unapproved, approve } = options;
  const say = (text: string): void =>
    log.add({ from: 'connection', kind: 'text', text: secrets.hide(text), size: 0 });

  const send = (
    message: MarkedText,
    { secrets: more, allowedSecrets }: SocketMessageOptions
  ): SocketSent => {
    // First of all: the question must not show one of them either.
    const known = new Set(secrets.values.map(({ value }) => value));
    const learned = more.filter(({ value }) => !known.has(value));
    if (learned.length > 0) secrets.learn(learned);
    const shownOrigin = secrets.hide(origin);
    const canRemember = origin !== '' && shownOrigin === origin;
    const needed = unapproved(secretNamesIn(message));
    if (!needed.every(name => allowedSecrets.includes(name))) {
      const ask = { origin: shownOrigin, secrets: needed, sendsFiles: false, isRedirect: false };
      return { kind: 'ask', ask: { ...ask, canRemember } };
    }
    if (needed.length > 0) approve(needed);
    session.send(message.text);
    const text = secrets.hide(maskMarked(message));
    log.add({ from: 'user', kind: 'text', text, size: Buffer.byteLength(message.text) });
    return { kind: 'sent', origin: canRemember && needed.length > 0 ? origin : undefined };
  };

  const state: LiveState = { kind: 'socket', protocol: protocol && secrets.hide(protocol) };
  const log = goLive(options, keep.hop, state, {
    stop: () => session.stop(),
    send
  });
  say(state.protocol ? `Connected, with the protocol ${state.protocol}.` : 'Connected.');
  const session = new WebSocketSession(socket, {
    first,
    signal: keep.signal,
    take: message => {
      if (message.kind === 'text') {
        const { text, size } = message;
        log.add({ from: 'server', kind: 'text', text: secrets.hide(text), size });
        return;
      }
      const { bytes } = message;
      const start = bytes.subarray(0, HEX_BYTES + MAX_SECRET).toString('utf8');
      // A secret can be in bytes too, and hex would give it away.
      const isMasked = secrets.find(start).secrets.length > 0;
      const text = isMasked
        ? '(not shown: it holds a secret)'
        : bytes.subarray(0, HEX_BYTES).toString('hex').replace(/../g, '$& ').trimEnd();
      const isCut = !isMasked && bytes.length > HEX_BYTES;
      log.add({ from: 'server', kind: 'binary', text, size: bytes.length, isCut });
    }
  });
  const { by, code, reason, problem } = await session.ended;
  const said = reason === '' ? '' : ` ${reason}`;
  if (problem !== undefined) say(problem);
  else say(`Closed by ${by === 'user' ? 'you' : 'the server'}${code ? ` (${code})` : ''}.${said}`);
  const kept = await keepBody(head, nothing(), { ...keep, downloadTo: undefined });
  desk.end(id, kept.replyId);
  if (problem !== undefined) {
    kept.body.problem = { kind: 'incomplete', message: secrets.hide(problem) };
  }
  return { kept, live: { ...state, liveId: id, endedBy: by, code, reason: secrets.hide(reason) } };
}
