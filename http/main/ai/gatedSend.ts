import { oneLine, redactSecrets, type AgentToolContext } from '@host/main/aiTools';
import { errorMessage } from '@shared/utils/errors';
import { assistantSendTier } from '@ext/http/shared/assistantPolicy';
import type { FinalOutcome } from '../exchange';
import type { ShownRequest, UnattendedSend } from '../requestRunner';
import type { Sending } from './collections';
import type { HttpAccess } from './httpAccess';
import { operationText } from './requestText';

/** An environment a tool may use, as the host's broker hands it out. */
export type OpenedEnvironment = Extract<
  Awaited<ReturnType<NonNullable<AgentToolContext['broker']>['remote']>>,
  { ok: true }
> & { access: HttpAccess };

type Gate = Awaited<ReturnType<NonNullable<AgentToolContext['authorize']>>>;

export type GatedOutcome =
  /** The user or their settings said no, and nothing was sent. */
  | { kind: 'refused'; message: string }
  | { kind: 'error'; message: string }
  | { kind: 'ended'; outcome: FinalOutcome };

/** What a request came to that brought no reply. */
export const NOT_A_REPLY = {
  problems: 'not sent',
  failed: 'failed',
  cancelled: 'not sent',
  'scripts-not-allowed': 'not sent'
} as const;

/** The one way a tool sends: the host's gate sees exactly what would leave, each time, and its record gets the end. */
export async function sendGated(
  request: Sending,
  { access, connection }: OpenedEnvironment,
  tool: string,
  ctx: AgentToolContext,
  options: Omit<UnattendedSend, 'signal' | 'approve'> = {}
): Promise<GatedOutcome> {
  let gate: Gate | undefined;
  const approve = async (shown: ShownRequest): Promise<boolean> => {
    gate = await ctx.authorize!({
      kind: 'http',
      connectionId: connection.id,
      tool,
      tier: assistantSendTier(shown),
      operation: operationText(shown),
      summary: `${shown.method} ${oneLine(shown.origin, 120)} with ${connection.name}${shown.goesToKnownOrigin ? '' : ', a server this environment does not name'}`,
      // Its secrets are masked; the user must see everything else that leaves.
      shownAsIs: true
    });
    return gate.allowed;
  };
  const finish = (...end: Parameters<Extract<Gate, { allowed: true }>['finish']>): void => {
    if (gate?.allowed) gate.finish(...end);
  };
  let outcome: FinalOutcome;
  try {
    outcome = await access.send(request, {
      ...options,
      signal: ctx.signal ?? new AbortController().signal,
      approve
    });
  } catch (err) {
    finish('error');
    return { kind: 'error', message: oneLine(redactSecrets(errorMessage(err)), 300) };
  }
  if (gate && !gate.allowed) return { kind: 'refused', message: gate.message };
  if (outcome.kind === 'reply') finish('ok', `status ${outcome.reply.status}`);
  else finish(outcome.kind === 'cancelled' ? 'cancelled' : 'error', NOT_A_REPLY[outcome.kind]);
  return { kind: 'ended', outcome };
}
