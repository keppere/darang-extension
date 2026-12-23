import type { Client } from 'ssh2';

/** Longest version text kept: a real one is `OpenSSH_9.6p1`; this only bounds a hostile server. */
const MAX_LENGTH = 64;

/**
 * The software a server names in its SSH identification line (`SSH-2.0-OpenSSH_9.6p1 Ubuntu-3` gives
 * `OpenSSH_9.6p1`), which ssh2 keeps as `_remoteVer` after the handshake. ssh2 has no public way to
 * read it, so this guards the access: a different shape gives `undefined`, never a throw.
 *
 * The text comes from the remote end and is shown in the status bar, so it keeps only printable
 * ASCII and is cut short.
 */
export function readServerVersion(client: Client | null | undefined): string | undefined {
  const raw = (client as unknown as { _remoteVer?: unknown } | null | undefined)?._remoteVer;
  if (typeof raw !== 'string') return undefined;
  const clean = raw.replace(/[^\x20-\x7e]/g, '').trim();
  return clean ? clean.slice(0, MAX_LENGTH) : undefined;
}
