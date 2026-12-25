import type { HttpReply } from '@ext/http/shared/send.types';

/** What the part with the checks is called, or `undefined` when there is nothing to show in it. */
export function checksLabelOf({
  checks = [],
  captured = []
}: Pick<HttpReply, 'checks' | 'captured'>): string | undefined {
  if (checks.length === 0) {
    return captured.length === 0 ? undefined : `Captured (${captured.length})`;
  }
  const failed = checks.filter(({ isPassed }) => !isPassed).length;
  return failed > 0
    ? `Checks (${failed} of ${checks.length} failed)`
    : `Checks (${checks.length} passed)`;
}
