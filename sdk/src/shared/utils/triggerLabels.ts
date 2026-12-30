import { labelSharedNames } from './sharedNameLabels';

/** What a trigger is, apart from how a list shows it: each table can have one of a name. */
export interface TriggerIdentity {
  name: string;
  table: string;
}

/** Each trigger with the label a list shows for it. Those that share a name carry their table. */
export function labelTriggers<T extends TriggerIdentity>(
  triggers: readonly T[]
): { label: string; trigger: T }[] {
  return labelSharedNames(triggers, ({ name, table }) => `${name} (${table})`).map(
    ({ label, entry }) => ({ label, trigger: entry })
  );
}
