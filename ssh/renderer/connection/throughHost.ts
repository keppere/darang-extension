import type { TunnelMatch } from '@host/renderer/query';

/** The connections, of any kind, whose tunnel goes through `hostId`. */
export const throughHost =
  (hostId: string): TunnelMatch =>
  config =>
    config.sshTunnel?.hostId === hostId ? {} : undefined;
