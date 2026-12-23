import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'whiteboard',
  label: 'Whiteboard',
  description: 'Whiteboards for diagrams and sketches, saved as documents.',
  version: '1.1.0',
  // Keeps startup: registers document kind metadata, key ownership, AI catalog and restored-tab initializer.
  activation: ['startup'],
  documentKinds: ['whiteboard']
};
