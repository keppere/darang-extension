import { Globe } from 'lucide-react';
import type { SidebarSectionDef } from '@host/renderer/sidebarSections';
import { editEnvironment } from '../environmentMenu';
import { findEnvironment, useEnvironmentsStore } from '../environments.store';
import { openImport } from '../transfer/import.store';

/** One environment in the sidebar, with the tabs open on it beneath. */
export const environmentSidebarSection: SidebarSectionDef = {
  prefix: 'http:',
  kindLabel: 'HTTP environment',
  closeLabel: 'this environment',
  useHeader: id => {
    const environment = useEnvironmentsStore(s => findEnvironment(s.environments, id));
    return {
      name: environment?.name ?? 'HTTP environment',
      detail: environment?.baseUrl ?? '',
      environment: environment?.environment,
      status: 'disconnected',
      Icon: Globe,
      exists: environment !== undefined
    };
  },
  openItems: () => [],
  menuItems: id => [
    { label: 'Edit environment…', onClick: () => void editEnvironment(id) },
    { label: 'Import…', onClick: () => openImport({ environmentId: id }) }
  ]
};
