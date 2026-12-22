import type { SshHostConfig } from '@ext/ssh/shared/types';

/** An SSH host being edited in the connection dialog: the host minus identity and bookkeeping fields. */
export type SshDraft = Pick<
  SshHostConfig,
  | 'host'
  | 'port'
  | 'user'
  | 'auth'
  | 'keepaliveIntervalSec'
  | 'startupCommand'
  | 'jumpHostId'
  | 'forwards'
  | 'remoteForwards'
  | 'dynamicForwards'
  | 'terminal'
  | 'legacyAlgorithms'
>;
