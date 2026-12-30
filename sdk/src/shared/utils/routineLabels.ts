import { labelSharedNames } from './sharedNameLabels';

/** What a routine is, apart from how a list shows it. */
export interface RoutineIdentity {
  name: string;
  argTypes: string;
}

/** Each routine with the label a list shows for it. Overloads share a name, so those carry their arguments. */
export function labelRoutines<T extends RoutineIdentity>(
  routines: readonly T[]
): { label: string; routine: T }[] {
  return labelSharedNames(routines, ({ name, argTypes }) => `${name}(${argTypes})`).map(
    ({ label, entry }) => ({ label, routine: entry })
  );
}
