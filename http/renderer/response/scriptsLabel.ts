import type { HttpScriptReport } from '@ext/http/shared/send.types';

/** What the part with the logs is called, or `undefined` when no script ran. */
export function scriptsLabelOf(scripts: readonly HttpScriptReport[] = []): string | undefined {
  if (scripts.length === 0) return undefined;
  const failed = scripts.filter(({ failure }) => failure !== undefined).length;
  return failed === 0 ? 'Scripts' : `Scripts (${failed} failed)`;
}
