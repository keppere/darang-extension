import type { RemoteKindWords } from '@host/shared/remoteKinds';

/** SSH hosts, as the assistant names them. */
export const SSH_KIND_WORDS: RemoteKindWords = {
  label: 'SSH host',
  noun: 'host',
  userStep:
    'Ask the user to connect this host once in Darang (trust its host key and save its credentials), then try again.',
  tabKindPrefix: 'ssh'
};
