import type { HomeResourceDef } from '@host/renderer/homeResources';
import { EnvironmentCard } from './EnvironmentCard';

/** Saved environments on Home. A request opens its own connection, so none is ever "connected". */
export const environmentHomeResource: HomeResourceDef = {
  connectedIds: () => [],
  Card: EnvironmentCard
};
