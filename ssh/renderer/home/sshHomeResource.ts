import type { HomeResourceDef } from '@host/renderer/homeResources';
import { useSshStore } from '../ssh.store';
import { SshHostCard } from './SshHostCard';

/** Saved SSH hosts on Home: a card each, connected hosts first. */
export const sshHomeResource: HomeResourceDef = {
  connectedIds: () =>
    Object.values(useSshStore.getState().sessions)
      .filter(session => session.status.state === 'ready')
      .map(session => session.hostId),
  Card: SshHostCard
};
