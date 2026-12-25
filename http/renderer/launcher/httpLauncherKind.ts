import type { LauncherAppModel } from '@host/renderer/launcherApps';
import type {
  LauncherAppSection,
  LauncherKindDef,
  LauncherPickerItem
} from '@host/renderer/launcherKinds';
import { useHttpHomeResults } from './useHttpHomeResults';

const NO_SECTION: LauncherAppSection = {
  rows: [],
  owns: () => false,
  primaryLabel: () => '',
  activate: () => 'stay',
  actions: () => []
};
const NO_PICKER_ITEMS: readonly LauncherPickerItem[] = [];
const NO_SCHEMA: LauncherAppModel = {
  rows: [],
  status: 'ready',
  emptyMessage: '',
  placeholder: '',
  context: '',
  primaryLabel: () => '',
  activate: () => 'stay',
  actions: () => []
};

/** Requests are found from the home search. An environment has no schema, and is not in the Explorer. */
export const httpLauncherKind: LauncherKindDef = {
  useHomeResults: useHttpHomeResults,
  useExplorerSection: () => NO_SECTION,
  usePickerItems: () => NO_PICKER_ITEMS,
  useSchemaModel: () => NO_SCHEMA
};
