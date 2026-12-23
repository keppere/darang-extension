import { lazy } from 'react';
import type { AppWindowDef } from '@host/renderer/appWindows';

export const knownHostsWindow: AppWindowDef = {
  title: 'SSH known hosts',
  Component: lazy(() =>
    import('./components/KnownHostsDialog').then(m => ({ default: m.KnownHostsDialog }))
  )
};

export const importSshConfigWindow: AppWindowDef = {
  title: 'Import SSH config',
  Component: lazy(() =>
    import('./components/ImportSshConfigDialog').then(m => ({ default: m.ImportSshConfigDialog }))
  )
};
