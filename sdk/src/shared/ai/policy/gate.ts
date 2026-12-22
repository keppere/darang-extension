// ──────────────────────────────────────────────
// The policy gate: may the assistant do this, and does the user have to say yes?
//
// Pure rules, no I/O, so the main process (which enforces them) and the renderer (which words the
// approval card) read the same answer. The inputs are facts about the action and its target; the
// output is allow, ask or deny, plus what the approval card must demand.
//
//   access  off        nothing, not even a read
//           read       reads only
//           read-write writes allowed, but still asked (see below)
//   mode    read-only  the global switch: reads only, everywhere
//           ask-all    every write asks, nothing is remembered
//           default    a write asks unless the user granted it for this connection
//           bypass     a change does not ask, production included: the user chose to let the assistant act on
//                      its own. A destructive action still asks. The user's per-connection limits still hold
//                      (access off or read, a read-only cluster), and everything is still audited.
//   production         a write always asks and is never remembered; a destructive action also needs
//                      the connection's name typed
//   destructive        always asks, never remembered
// ──────────────────────────────────────────────

import type { PolicyKind } from '@shared/utils/aiDataPolicy';
import type { AIActionMode, AIConnectionAccess } from '@shared/types/ai.types';
import type { DbEnvironment } from '@shared/types/connection.types';

export type ActionTier = 'read' | 'write' | 'destructive';

export interface GateInput {
  tier: ActionTier;
  /** The connection's tag. Untagged counts as development. */
  environment?: DbEnvironment;
  /** The user's per-connection setting. Absent means the default for that kind (see `defaultAccess`). */
  access: AIConnectionAccess;
  /** The global action mode. */
  mode: AIActionMode;
  /** The target refuses writes by itself (a cluster saved as read-only). */
  targetReadOnly?: boolean;
  /** The user ticked "don't ask again" for this kind of action on this connection earlier. */
  granted?: boolean;
  /**
   * What the target is. Only a database write can be remembered: a shell command or a cluster change is
   * different every time, and "allow commands on this host" is a standing shell. Absent means a database.
   */
  kind?: PolicyKind;
}

export type GateVerdict = 'allow' | 'ask' | 'deny';

export interface GateDecision {
  verdict: GateVerdict;
  tier: ActionTier;
  /** For `deny` (said to the model and the user) and for `ask` (shown on the card). */
  reason: string;
  /** The approval card asks for the connection's name to be typed. */
  requireTypedName: boolean;
  /** The card may offer "don't ask again for this connection". */
  allowRemember: boolean;
}

/**
 * The access a connection has when the user never set one: read-only for production databases and
 * for every remote host and cluster (the riskier kinds), read-write otherwise. Writes are still asked.
 */
export function defaultAccess(kind: PolicyKind, environment?: DbEnvironment): AIConnectionAccess {
  if (kind !== 'database') return 'read';
  return environment === 'production' ? 'read' : 'read-write';
}

const decision = (
  verdict: GateVerdict,
  tier: ActionTier,
  reason: string,
  extra: Partial<Pick<GateDecision, 'requireTypedName' | 'allowRemember'>> = {}
): GateDecision => ({
  verdict,
  tier,
  reason,
  requireTypedName: false,
  allowRemember: false,
  ...extra
});

export function decide(input: GateInput): GateDecision {
  const { tier, environment, access, mode } = input;
  const rememberable = (input.kind ?? 'database') === 'database';
  const production = environment === 'production';

  if (access === 'off') {
    return decision('deny', tier, 'The user switched the assistant off for this connection.');
  }
  if (tier === 'read') return decision('allow', tier, '');

  if (mode === 'read-only') {
    return decision(
      'deny',
      tier,
      'The assistant is in read-only mode, so it cannot change anything.'
    );
  }
  if (access === 'read') {
    return decision(
      'deny',
      tier,
      production
        ? 'This is a production connection and the assistant may only read from it. Ask the user to do this themselves, or to allow writes for this connection in Settings > AI assistant.'
        : 'The assistant may only read from this connection. Ask the user to allow writes for it in Settings > AI assistant.'
    );
  }
  if (input.targetReadOnly) {
    return decision('deny', tier, 'This connection is marked read-only in Darang.');
  }
  // Bypass skips the card for a change, never for a destructive action (DROP, TRUNCATE, an unbounded DELETE, a
  // remote command that destroys): that always asks, and never offers to remember the answer.
  if (mode === 'bypass' && tier !== 'destructive') {
    return decision(
      'allow',
      tier,
      'Permissions are bypassed: the user chose to let the assistant make changes without asking.'
    );
  }

  if (tier === 'destructive') {
    return decision('ask', tier, 'This can destroy data or interrupt a service.', {
      requireTypedName: production
    });
  }

  // A write.
  if (production) {
    return decision('ask', tier, 'This changes a production connection.');
  }
  if (mode === 'ask-all') return decision('ask', tier, 'Every change is confirmed in this mode.');
  if (input.granted && rememberable) {
    return decision('allow', tier, 'Allowed earlier for this connection.');
  }
  return decision('ask', tier, 'This changes data or configuration.', {
    allowRemember: rememberable
  });
}
