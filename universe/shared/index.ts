import type { ExtensionSharedContribution } from '@host/shared/sharedContributions';
import { manifest } from '../manifest';

export const universeShared = {
  manifest,
  order: 30,
  aiOpenTabKinds: ['universe'],
  launcherAppIds: ['universe']
} as const satisfies ExtensionSharedContribution;
