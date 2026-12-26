import { randomUUID } from 'node:crypto';
import { errorMessage } from '@shared/utils/errors';
import type { HttpBodyProblem, HttpReply } from '@ext/http/shared/send.types';
import { FIRST_PART_BYTES, type BodyStore, type BodyWriter } from './bodyStore';
import { contentKindOf, type ContentKind } from './contentKind';
import { ExplainedError } from './connectionErrors';
import { decodeBody } from './decodeBody';
import type { HopControl, ReplyHead } from './hop';
import type { KnownSecrets } from './knownSecrets';
import { holdsSecret, longestSecretBytes } from './maskedPart';

/** Enough of a body to tell text from anything else. */
const SNIFFED_BYTES = 4096;

export interface KeptBody {
  replyId: string;
  body: HttpReply['body'];
}

/** A body as it came, before anyone else can read it. */
export interface WrittenBody extends ContentKind {
  size: number;
  problem?: HttpBodyProblem;
  /** Its bytes. Absent for one that went to a file of the user. */
  read?(): Promise<Uint8Array>;
}

export interface KeepOptions {
  bodies: BodyStore;
  /** Of the request: a reply to HEAD has no body, whatever its headers say. */
  method: string;
  maxBodyBytes: number;
  isInMemory: boolean;
  /** The body goes to this file and nowhere else, whatever its size. */
  downloadTo?: string;
  secrets: KnownSecrets;
  /** Called before the body can be read as text: what it adds to `secrets` is masked in this very body. */
  onReceived(body: WrittenBody): Promise<void>;
  /** Aborts when the user cancels; the hop's also at the time limit, which keeps what came before. */
  signal: AbortSignal;
  hop: HopControl;
  /** Reads along while it arrives, and can end it: what came so far is then the whole body. */
  follower?: BodyFollower;
}

export interface BodyFollower {
  see(chunk: Uint8Array): void;
  readonly isStopped: boolean;
}

const hasNoBody = (method: string, status: number): boolean =>
  method.toUpperCase() === 'HEAD' || status === 204 || status === 304;

interface ReceivedBody {
  size: number;
  /** Its first bytes. */
  start: Buffer;
  problem?: HttpBodyProblem;
}

/** Decodes the body of a reply and writes it, as far as it comes. */
async function receive(
  head: ReplyHead,
  source: AsyncIterable<Buffer>,
  writer: BodyWriter,
  {
    method,
    maxBodyBytes,
    secrets,
    signal,
    hop,
    follower
  }: Pick<KeepOptions, 'method' | 'maxBodyBytes' | 'secrets' | 'signal' | 'hop' | 'follower'>
): Promise<ReceivedBody> {
  let size = 0;
  let start = Buffer.alloc(0);
  let problem: HttpBodyProblem | undefined;
  const { chunks, unknownEncoding } = hasNoBody(method, head.status)
    ? { chunks: source }
    : decodeBody(source, head.headers['content-encoding']);
  if (unknownEncoding) {
    problem = { kind: 'unknown-encoding', encoding: secrets.hide(unknownEncoding) };
  }
  try {
    for await (const chunk of chunks) {
      // Chunks that had already arrived would otherwise still be written.
      hop.signal.throwIfAborted();
      const kept = chunk.subarray(0, maxBodyBytes - size);
      if (start.length < SNIFFED_BYTES) {
        start = Buffer.concat([start, kept.subarray(0, SNIFFED_BYTES - start.length)]);
      }
      await writer.write(kept);
      size += kept.length;
      follower?.see(kept);
      if (kept.length < chunk.length) {
        problem = { kind: 'too-large', limit: maxBodyBytes };
        break;
      }
    }
  } catch (err) {
    signal.throwIfAborted();
    if (follower?.isStopped) return { size, start };
    const cause: unknown = hop.signal.aborted ? hop.signal.reason : err;
    const message =
      cause instanceof ExplainedError
        ? cause.message
        : ((await hop.explainLoss(cause)) ??
          `The body could not be read to its end: ${errorMessage(cause)}`);
    problem = { kind: 'incomplete', message: secrets.hide(message) };
  }
  signal.throwIfAborted();
  hop.markEnd();
  return { size, start, problem };
}

/** Searching a larger file would keep the user waiting. */
const MAX_SEARCHED_BYTES = 64 * 1024 * 1024;

/** The file has the body as it came, and nobody sees it here: whether it repeats a secret has to be said. */
async function secretsInDownload(
  path: string,
  { isText, charset, size }: ContentKind & { size: number },
  { secrets, signal }: Pick<KeepOptions, 'secrets' | 'signal'>
): Promise<HttpReply['body']['savedSecrets']> {
  if (!isText || secrets.values.length === 0) return undefined;
  if (size > MAX_SEARCHED_BYTES) return 'not-searched';
  const longestSecret = longestSecretBytes(secrets.values);
  try {
    const text = { path, size, charset, findSecrets: secrets.find, longestSecret };
    return (await holdsSecret(text, signal)) ? 'found' : undefined;
  } catch {
    // The file is written, whatever keeps it from being read again.
    return 'not-searched';
  }
}

/** Writes the body to the file the user chose. One that is not whole leaves nothing behind. */
async function downloadBody(
  head: ReplyHead,
  source: AsyncIterable<Buffer>,
  destination: string,
  options: KeepOptions
): Promise<KeptBody> {
  const { writer, undo } = await options.bodies.createDownload(destination);
  try {
    const received = await receive(head, source, writer, { ...options, maxBodyBytes: Infinity });
    const { size, start, problem } = received;
    const isWhole = problem?.kind !== 'incomplete';
    if (isWhole) await writer.close();
    else await undo();
    const contentType = head.headers['content-type'];
    const kind = contentKindOf(contentType, start);
    await options.onReceived({ ...kind, size, problem });
    return {
      // Of nothing that is kept: there is only the file.
      replyId: randomUUID(),
      body: {
        size,
        isText: kind.isText,
        contentType: contentType && options.secrets.hide(contentType),
        problem,
        ...(isWhole && {
          savedTo: destination,
          savedSecrets: await secretsInDownload(destination, { ...kind, size }, options)
        })
      }
    };
  } catch (err) {
    await undo();
    throw err;
  }
}

/** Decodes the body of a reply and keeps it, as far as it came. */
export async function keepBody(
  head: ReplyHead,
  source: AsyncIterable<Buffer>,
  options: KeepOptions
): Promise<KeptBody> {
  const { bodies, isInMemory, downloadTo, secrets, onReceived, signal } = options;
  if (downloadTo !== undefined) return downloadBody(head, source, downloadTo, options);
  const { replyId, writer } = await bodies.create({ isInMemory });
  const contentType = head.headers['content-type'];
  let received: ReceivedBody;
  let kind: ContentKind;
  try {
    received = await receive(head, source, writer, options);
    await writer.close();
    kind = contentKindOf(contentType, received.start);
    const { size, problem } = received;
    await onReceived({ ...kind, size, problem, read: () => bodies.readWritten(replyId) });
  } catch (err) {
    await bodies.abandon(replyId, writer);
    throw err;
  }

  const { size, problem } = received;
  const longestSecret = longestSecretBytes(secrets.values);
  try {
    await bodies.keep(replyId, { ...kind, size, findSecrets: secrets.find, longestSecret });
    const firstPart =
      kind.isText && size > 0 && !isInMemory
        ? await bodies.readText(replyId, 0, FIRST_PART_BYTES)
        : undefined;
    signal.throwIfAborted();
    return {
      replyId,
      body: {
        size,
        isText: kind.isText,
        contentType: contentType && secrets.hide(contentType),
        problem,
        firstPart
      }
    };
  } catch (err) {
    await bodies.discard([replyId]);
    throw err;
  }
}
