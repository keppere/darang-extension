// ──────────────────────────────────────────────
// Which connections belong to this machine only.
//
// A connection pointing at the loopback interface names a server on whichever
// machine opened it. Syncing it to the cloud puts a row on every other device
// that either fails to connect or — worse — silently reaches a *different*
// database that happens to listen on the same local port. A file-engine connection
// is the same problem in a different shape: it names a file path, which resolves
// somewhere else, or nowhere, on any other machine. Each device keeps its own.
// ──────────────────────────────────────────────

import type { ConnectionConfig } from '../types/connection.types';
import { getConnectionCapabilities } from '@core/dialects/connection/registry';

/**
 * Whether `host` names the loopback interface.
 *
 * Covers the whole 127.0.0.0/8 range, not just 127.0.0.1 — every address in it
 * is loopback, and 127.0.0.2 is a normal way to pin a second local service.
 * `.localhost` is reserved for loopback by RFC 6761, so subdomains of it count
 * too. `0.0.0.0` and `::` are wildcard bind addresses rather than destinations,
 * but as a *connect* target they can only mean this machine.
 */
export function isLoopbackHost(host: string | undefined | null): boolean {
  if (!host) return false;

  // Tolerate the bracketed IPv6 form and a trailing :port some users paste in.
  let value = host.trim().toLowerCase();
  const bracketed = value.match(/^\[(.+)\](?::\d+)?$/);
  if (bracketed) {
    value = bracketed[1];
  } else if (!value.includes('::') && (value.match(/:/g) || []).length === 1) {
    value = value.slice(0, value.indexOf(':'));
  }
  if (!value) return false;

  if (value === 'localhost' || value.endsWith('.localhost')) return true;
  if (value === '::1' || value === '::' || value === '0:0:0:0:0:0:0:1') return true;
  if (value === '0.0.0.0') return true;

  // IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1
  const mapped = value.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return isLoopbackHost(mapped[1]);

  const ipv4 = value.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some(o => o > 255)) return false;
    return octets[0] === 127;
  }

  return false;
}

/**
 * Whether this connection must stay on the device that created it.
 *
 * File-engine connections are always local: the connection is a path on this filesystem (or
 * `:memory:`, which does not outlive the process), so it can only resolve
 * elsewhere — or nowhere — on another machine. The rare exception, the same
 * absolute path on a shared mount, is not worth syncing a broken row for
 * everyone else.
 *
 * A tunnel is the deliberate exception on the host side: there `host` is
 * resolved on the far side of the tunnel, so `localhost` means the remote server's
 * own loopback — genuinely the same database from any device that can reach it.
 *
 * `dialect` is required rather than optional because it lives in its own column
 * while the rest of the config is sealed in the encrypted payload; making it
 * mandatory stops a caller silently passing a decrypted payload that lacks it.
 */
/** Dialects whose connection is a file on this device rather than a server: no host, no login, no password to ask for. */
export function isFileDatabaseDialect(dialect: ConnectionConfig['dialect']): boolean {
  return getConnectionCapabilities(dialect).connectionShape === 'file';
}

export function isLocalOnlyConnection(
  config: Pick<ConnectionConfig, 'dialect'> &
    Partial<Pick<ConnectionConfig, 'host' | 'sshTunnel' | 'kubeTunnel'>>
): boolean {
  if (isFileDatabaseDialect(config.dialect)) return true;
  // The host is as seen from the far side of a tunnel: `localhost` there is the same server on every device.
  if (config.sshTunnel?.hostId || config.kubeTunnel?.clusterId) return false;
  return isLoopbackHost(config.host);
}
