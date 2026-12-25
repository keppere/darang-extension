import type { ActionTier } from '@shared/ai/policy/gate';
import type { ShownHeader } from './send.types';

const READING_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** `X-HTTP-Method-Override` and its like: the server does what it says, whatever the method is. */
const METHOD_OVERRIDE = /^x-(?:http-)?method(?:-override)?$/i;

/**
 * How far a request that the assistant sends reaches. A URL can carry data out, so any server the environment does not
 * name counts as destructive: that always asks, also when the user lets the assistant change things by itself.
 */
export function assistantSendTier({
  method,
  headers,
  goesToKnownOrigin
}: {
  method: string;
  headers: readonly ShownHeader[];
  goesToKnownOrigin: boolean;
}): ActionTier {
  if (!goesToKnownOrigin || headers.some(({ name }) => METHOD_OVERRIDE.test(name.trim()))) {
    return 'destructive';
  }
  const verb = method.trim().toUpperCase();
  if (verb === 'DELETE') return 'destructive';
  return READING_METHODS.has(verb) ? 'read' : 'write';
}
