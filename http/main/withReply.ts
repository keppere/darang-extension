import type { HttpReply } from '../shared/send.types';
import type { FinalOutcome } from './exchange';

/** Does more once a reply is there. When that is stopped or fails, nobody takes the reply any more, and it is let go. */
export async function withReply(
  outcome: FinalOutcome,
  work: (reply: HttpReply) => Promise<HttpReply>,
  { signal, discard }: { signal: AbortSignal; discard(replyIds: string[]): void }
): Promise<FinalOutcome> {
  if (outcome.kind !== 'reply') return outcome;
  try {
    signal.throwIfAborted();
    const reply = await work(outcome.reply);
    // It can be stopped while the last answer is on its way.
    signal.throwIfAborted();
    return { ...outcome, reply };
  } catch (err) {
    discard([outcome.reply.replyId]);
    throw err;
  }
}
