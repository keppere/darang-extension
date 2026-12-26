import type { SecretValue } from '@ext/http/shared/environment';
import type { HttpSendRequest } from '@ext/http/shared/send.types';
import type { CapturedValues } from '../capturedValues';
import type { FinalOutcome } from '../exchange';

type EnvironmentId = string | undefined;

/**
 * The names that a request of a run was to capture and did not, by environment. They have no value for what follows in the run:
 * the one before can be another user's session.
 */
export class OutdatedValues {
  private readonly byEnvironment = new Map<EnvironmentId, Map<string, string | undefined>>();

  has = (environmentId: EnvironmentId, name: string): boolean =>
    this.byEnvironment.get(environmentId)?.has(name) ?? false;

  add(environmentId: EnvironmentId, name: string, value: string | undefined): void {
    const names = this.byEnvironment.get(environmentId) ?? new Map<string, string | undefined>();
    names.set(name, value ?? names.get(name));
    this.byEnvironment.set(environmentId, names);
  }

  /** The name has a new value. */
  delete(environmentId: EnvironmentId, name: string): void {
    this.byEnvironment.get(environmentId)?.delete(name);
  }

  /** The values it took away. A server can still repeat one, and it is as good as a secret. */
  toHide(environmentId: EnvironmentId): SecretValue[] {
    return [...(this.byEnvironment.get(environmentId) ?? [])].flatMap(([name, value]) =>
      value === undefined ? [] : [{ name, value }]
    );
  }
}

/**
 * Notes, once, what a request of a run was to capture and did not. Call it when the reply is there, before a script can set the name,
 * and in any case at the end: a request that was never sent brought nothing either.
 */
export function captureKeeper(
  { captures = [], request }: Pick<HttpSendRequest, 'captures' | 'request'>,
  environmentId: EnvironmentId,
  {
    outdated,
    captured,
    signal
  }: {
    outdated: OutdatedValues;
    captured: Pick<CapturedValues, 'valuesOf' | 'remove'>;
    signal: AbortSignal;
  }
): (outcome?: FinalOutcome) => void {
  let isDone = false;
  return outcome => {
    // One that was cancelled says nothing about the value, and nothing follows it.
    if (isDone || signal.aborted || request.socket) return;
    isDone = true;
    const results = (outcome?.kind === 'reply' && outcome.reply.captured) || [];
    const brought = new Set(
      results.filter(({ problem }) => problem === undefined).map(({ variable }) => variable)
    );
    for (const capture of captures) {
      if (capture.kind === 'unsupported' || capture.enabled === false) continue;
      const name = capture.variable.trim();
      if (name === '') continue;
      if (brought.has(name)) {
        outdated.delete(environmentId, name);
        continue;
      }
      const before = environmentId && captured.valuesOf(environmentId).get(name);
      outdated.add(environmentId, name, before);
      if (environmentId !== undefined && before !== undefined) captured.remove(environmentId, name);
    }
  };
}
