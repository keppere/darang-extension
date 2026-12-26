import type { SecretValue } from '../shared/environment';
import type { HttpCapturedValue } from '../shared/send.types';
import { longEnoughToHide } from '../shared/checks/captureValues';

/** Of one environment. Every reply is searched for each of its values, which takes a second for 50 KB of them. */
const MAX_VALUES = 50;
const MAX_TOTAL_LENGTH = 32 * 1024;
export const NO_ROOM =
  'There is no room for it: an environment keeps 50 values at most, 32 KB in all. Clear some of them first.';

interface Captured {
  value: string;
  capturedAt: number;
  from?: string;
}

/** Values taken from replies, by environment. In memory only: they are gone when the app closes, and never sync. */
export class CapturedValues {
  private readonly byEnvironment = new Map<string, Map<string, Captured>>();

  /** Environments that were deleted. A reply to one can still be on its way. */
  private readonly deleted = new Set<string>();

  constructor(private readonly onChange: () => void) {}

  private entriesOf(environmentId: string): [string, Captured][] {
    return [...(this.byEnvironment.get(environmentId) ?? [])];
  }

  /** For the scope of a request. */
  valuesOf(environmentId: string): ReadonlyMap<string, string> {
    return new Map(this.entriesOf(environmentId).map(([name, { value }]) => [name, value]));
  }

  /** To find them in what a server writes. */
  secretsOf(environmentId: string): SecretValue[] {
    return longEnoughToHide(
      this.entriesOf(environmentId).map(([name, { value }]) => ({ name, value }))
    );
  }

  /** What the window may know without asking: everything but the values. */
  list(environmentId: string): HttpCapturedValue[] {
    return this.entriesOf(environmentId).map(([name, { capturedAt, from }]) => ({
      name,
      capturedAt,
      from
    }));
  }

  reveal(environmentId: string, name: string): string | undefined {
    return this.byEnvironment.get(environmentId)?.get(name)?.value;
  }

  /** Answers with the names there was no room for. */
  keep(environmentId: string, values: readonly SecretValue[], from?: string): string[] {
    if (this.deleted.has(environmentId)) return [];
    const kept = this.byEnvironment.get(environmentId) ?? new Map<string, Captured>();
    const refused: string[] = [];
    let total = 0;
    for (const { value } of kept.values()) total += value.length;
    for (const { name, value } of values) {
      const before = kept.get(name);
      const next = total - (before?.value.length ?? 0) + value.length;
      if ((!before && kept.size >= MAX_VALUES) || next > MAX_TOTAL_LENGTH) {
        refused.push(name);
        continue;
      }
      total = next;
      kept.set(name, { value, capturedAt: Date.now(), from });
    }
    this.byEnvironment.set(environmentId, kept);
    this.onChange();
    return refused;
  }

  /** One of them, or all of an environment. */
  remove(environmentId: string, name?: string): void {
    if (name === undefined) this.byEnvironment.delete(environmentId);
    else this.byEnvironment.get(environmentId)?.delete(name);
    this.onChange();
  }

  /** For an environment that is deleted: it gets no values any more. */
  drop(environmentId: string): void {
    this.deleted.add(environmentId);
    this.remove(environmentId);
  }

  clear(): void {
    this.byEnvironment.clear();
    this.onChange();
  }
}
