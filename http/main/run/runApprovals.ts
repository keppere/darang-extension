import type { HttpAsk } from '@ext/http/shared/send.types';
import type { Answer } from '../conversations';

interface Decision {
  isAllowed: boolean;
  secrets: Set<string>;
  includesFiles: boolean;
}

/**
 * What the user said about each address, for one run. A yes stands for the secrets and files that were named; anything
 * more is asked about. A no stands for the whole address.
 */
export class RunApprovals {
  private readonly decisions = new Map<string, Decision>();

  /** `undefined` when the user has to say. */
  decide({ origin, secrets, sendsFiles }: HttpAsk): boolean | undefined {
    const decision = this.decisions.get(origin);
    if (!decision) return undefined;
    if (!decision.isAllowed) return false;
    const isCovered =
      secrets.every(name => decision.secrets.has(name)) && (!sendsFiles || decision.includesFiles);
    return isCovered || undefined;
  }

  note(
    { origin, secrets, sendsFiles, canRemember }: HttpAsk,
    { isAllowed }: Pick<Answer, 'isAllowed'>
  ): void {
    // Its name is masked, and another address could look the same.
    if (isAllowed && !canRemember) return;
    const before = this.decisions.get(origin);
    this.decisions.set(origin, {
      isAllowed,
      secrets: new Set([...(before?.secrets ?? []), ...secrets]),
      includesFiles: sendsFiles || (before?.includesFiles ?? false)
    });
  }
}
