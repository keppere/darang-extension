import type { KubeForwardPair } from '@ext/kubernetes/shared/types';

/**
 * Ports as people write them: `8080:80`, `80` (the same number here), `:80` or `0:80` (any free port here),
 * `8080:http` (a named port there), separated by commas or spaces.
 */
export function parseForwardPairs(text: string): { pairs: KubeForwardPair[]; error?: string } {
  const parts = text.split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return { pairs: [], error: 'Type a port, for example 8080:80' };
  const pairs: KubeForwardPair[] = [];
  for (const part of parts) {
    const [left, right, extra] = part.split(':');
    if (extra !== undefined) return { pairs: [], error: `${part} is not a port pair.` };
    const localText = left;
    const remoteText = right ?? left;
    const local = localText === '' ? 0 : Number(localText);
    if (!Number.isInteger(local) || local < 0 || local > 65535) {
      return { pairs: [], error: `${localText} is not a local port.` };
    }
    if (!remoteText) return { pairs: [], error: `${part} needs a port on the other side.` };
    const remote = /^\d+$/.test(remoteText) ? Number(remoteText) : remoteText;
    if (typeof remote === 'number' && (remote < 1 || remote > 65535)) {
      return { pairs: [], error: `${remoteText} is not a port.` };
    }
    pairs.push({ local, remote });
  }
  return { pairs };
}

/** The pairs back as text, as typed. */
export const formatForwardPairs = (pairs: KubeForwardPair[]): string =>
  pairs.map(p => `${p.local || ''}:${p.remote}`).join(', ');
