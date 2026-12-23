import { Orbit } from 'lucide-react';
import type { LauncherWindowApp } from '@host/renderer/launcherApps';

/** Listed with the apps, but it opens the Universe tab rather than a list in the launcher. */
export function createUniverseApp(onOpen: () => void): LauncherWindowApp {
  return {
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
    icon: Orbit,
    onOpen
  };
}
