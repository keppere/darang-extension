import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'notebook',
  label: 'Notebook',
  description: 'Markdown notebooks, saved as documents with your workspace.',
  version: '1.1.0',
  // Keeps startup: registers document kind metadata, page-title cache, AI catalog and restored-tab initializer.
  activation: ['startup'],
  documentKinds: ['notebook']
};
