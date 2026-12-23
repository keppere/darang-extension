import type { LauncherKindDef } from '@host/renderer/launcherKinds';
import { useKubeExplorerSection } from './useKubeExplorerSection';
import { useKubeHomeResults } from './useKubeHomeResults';
import { useKubePickerItems } from './useKubePickerItems';
import { useKubeSchemaModel } from './useKubeSchemaModel';

/** Clusters in the launcher: the home search, the Explorer's clusters, and the Schema app on one of them. */
export const kubeLauncherKind: LauncherKindDef = {
  useHomeResults: useKubeHomeResults,
  useExplorerSection: useKubeExplorerSection,
  usePickerItems: useKubePickerItems,
  useSchemaModel: useKubeSchemaModel
};
