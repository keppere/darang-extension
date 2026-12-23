import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'dashboard',
  label: 'Dashboard',
  description:
    'Dashboards of charts, tables and numbers built from your queries, saved as documents.',
  version: '1.1.0',
  // Keeps startup: registers document kind metadata, result visualizer, AI catalog and restored-tab initializer.
  activation: ['startup'],
  documentKinds: ['dashboard']
};
