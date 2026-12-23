/** How main words a 403 from the cluster's API; the renderer reads it back to tell a refusal from a passing failure. */
export const FORBIDDEN_PREFIX = 'Not allowed (403)';

/**
 * Whether an error the cluster gave will be the same on every try: the account may not do this. Trying again only
 * repeats the refusal (UAT F-3), so a list says so and waits for Refresh instead.
 */
export function isLastingRefusal(message: string): boolean {
  return message.startsWith(FORBIDDEN_PREFIX);
}
