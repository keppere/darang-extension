/** What a routine is, apart from how a list shows it. */
export interface RoutineIdentity {
  name: string;
  argTypes: string;
}

/** Each routine with the label a list shows for it. Overloads share a name, so those carry their arguments. */
export function labelRoutines<T extends RoutineIdentity>(
  routines: readonly T[]
): { label: string; routine: T }[] {
  const sharing = new Map<string, number>();
  for (const { name } of routines) sharing.set(name, (sharing.get(name) ?? 0) + 1);
  return routines.map(routine => ({
    label: sharing.get(routine.name) === 1 ? routine.name : `${routine.name}(${routine.argTypes})`,
    routine
  }));
}
