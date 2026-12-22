import { useMemo } from 'react';
import type { SshHostConfig } from '@ext/ssh/shared/types';
import { useInSelectedWorkspace } from '@host/renderer/workspaceScope';
import { useSshStore } from './ssh.store';

/** The hosts to offer in a picker: the selected workspace's, plus the one already chosen. */
export function useScopedSshHostsKeeping(chosen: string | null | undefined): SshHostConfig[] {
  const hosts = useSshStore(s => s.hosts);
  const inWorkspace = useInSelectedWorkspace();
  return useMemo(
    () => hosts.filter(h => h.id === chosen || inWorkspace(h.projects)),
    [hosts, inWorkspace, chosen]
  );
}
