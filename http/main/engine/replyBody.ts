import { randomUUID } from 'node:crypto';
import { errorMessage } from '@shared/utils/errors';
import type { SecretValue } from '@ext/http/shared/environment';
import { maskSecrets, type SecretFinder } from '@ext/http/shared/secretFinder';
import type { HttpBodyProblem, HttpReply } from '@ext/http/shared/send.types';
import type { BodyStore, BodyWriter } from './bodyStore';
import { contentKindOf } from './contentKind';
import { decodeBody } from './decodeBody';
import { TimeoutError, type HopControl, type ReplyHead } from './hop';
import { longestSecretBytes } from './maskedPart';

const FIRST_PART_BYTES = 1024 * 1024;
/** Enough of a body to tell text from anything else. */
const SNIFFED_BYTES = 4096;

export interface KeptBody {
  replyId: string;
  body: HttpReply['body'];
}

export interface KeepOptions {
  bodies: BodyStore;
  /** Of the request: a reply to HEAD has no body, whatever its headers say. */
  method: string;
  maxBodyBytes: number;
  isInMemory: boolean;
  /** The body goes to this file and nowhere else, whatever its size. */
  downloadTo?: string;
  secrets: readonly SecretValue[];
  findSecrets: SecretFinder;
  /** Aborts when the user cancels; the hop's also at the time limit, which keeps what came before. */
  signal: AbortSignal;
  hop: HopControl;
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
    findSecrets,
    signal,
    hop
  }: Pick<KeepOptions, 'method' | 'maxBodyBytes' | 'findSecrets' | 'signal' | 'hop'>
): Promise<ReceivedBody> {
  let size = 0;
  let start = Buffer.alloc(0);
  let problem: HttpBodyProblem | undefined;
  const { chunks, unknownEncoding } = hasNoBody(method, head.status)
    ? { chunks: source }
    : decodeBody(source, head.headers['content-encoding']);
  if (unknownEncoding) {
    problem = { kind: 'unknown-encoding', encoding: maskSecrets(unknownEncoding, findSecrets) };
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
      if (kept.length < chunk.length) {
        problem = { kind: 'too-large', limit: maxBodyBytes };
        break;
      }
    }
  } catch (err) {
    signal.throwIfAborted();
    const cause: unknown = hop.signal.aborted ? hop.signal.reason : err;
    const message =
      cause instanceof TimeoutError
        ? cause.message
        : ((await hop.explainLoss(cause)) ??
          `The body could not be read to its end: ${errorMessage(cause)}`);
    problem = { kind: 'incomplete', message: maskSecrets(message, findSecrets) };
  }
  signal.throwIfAborted();
  return { size, start, problem };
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
    return {
      // Of nothing that is kept: there is only the file.
      replyId: randomUUID(),
      body: {
        size,
        isText: contentKindOf(contentType, start).isText,
        contentType: contentType && maskSecrets(contentType, options.findSecrets),
        problem,
        savedTo: isWhole ? destination : undefined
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
  const { bodies, isInMemory, downloadTo, secrets, findSecrets, signal } = options;
  if (downloadTo !== undefined) return downloadBody(head, source, downloadTo, options);
  const { replyId, writer } = await bodies.create({ isInMemory });
  let received: ReceivedBody;
  try {
    received = await receive(head, source, writer, options);
    await writer.close();
  } catch (err) {
    await bodies.abandon(replyId, writer);
    throw err;
  }

  const { size, start, problem } = received;
  const contentType = head.headers['content-type'];
  const kind = contentKindOf(contentType, start);
  const longestSecret = longestSecretBytes(secrets);
  try {
    await bodies.keep(replyId, { ...kind, size, findSecrets, longestSecret });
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
        contentType: contentType && maskSecrets(contentType, findSecrets),
        problem,
        firstPart
      }
    };
  } catch (err) {
    await bodies.discard([replyId]);
    throw err;
  }
}
