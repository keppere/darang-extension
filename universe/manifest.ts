import type { ExtensionManifest } from '@host/shared/extension';

export const manifest: ExtensionManifest = {
  id: 'universe',
  label: 'Universe',
  description: 'An interactive 3D gravity simulation, opened as a tab.',
  version: '1.1.0',
  activation: ['onLauncher:universe', 'onTabKind:universe'],
  launcherItems: [
    {
      id: 'universe',
      title: 'Universe',
      subtitle: 'A simulated sky: gravity, stars, orbits and black holes',
      keywords: [
        'space',
        'stars',
        'planets',
        'orbit',
        'gravity',
        'solar system',
        'sky',
        'simulation',
        'galaxy'
      ],
      kind: 'window'
    }
  ]
};
