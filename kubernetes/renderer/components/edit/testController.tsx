import { useEffect, useReducer, type ReactNode } from 'react';
import { vi } from 'vitest';
import { deepEqual, readAt, REMOVE, type DraftControl } from '@ext/kubernetes/renderer/editing';
import type { EditPath } from '@ext/kubernetes/renderer/overview/types';
import { OverviewEditContext, type OverviewEditController } from './editContext';

/**
 * A plain controller for tests of the editable controls: it keeps its edits in a map, answers like the page's draft would
 * (the edited value where there is one, else the live object's) and records every call.
 */
export function makeController(
  live: unknown,
  opts: { enabled?: boolean; disabledReason?: string; conflicts?: string[] } = {}
) {
  const edits = new Map<string, { path: EditPath; control: DraftControl; value: unknown }>();
  const listeners = new Set<() => void>();
  const changed = () => listeners.forEach(fn => fn());
  const key = (path: EditPath) => JSON.stringify(path);
  const controller: OverviewEditController = {
    enabled: opts.enabled ?? true,
    disabledReason: opts.disabledReason,
    valueAt: path => (edits.has(key(path)) ? edits.get(key(path))!.value : readAt(live, path)),
    liveAt: path => readAt(live, path),
    isDirty: path => edits.has(key(path)),
    isConflict: path => (opts.conflicts ?? []).includes(key(path)),
    set: vi.fn((edit, value) => {
      if (value !== REMOVE && deepEqual(value, readAt(live, edit.path)))
        edits.delete(key(edit.path));
      else edits.set(key(edit.path), { ...edit, value });
      changed();
    }),
    revert: vi.fn(path => {
      edits.delete(key(path));
      changed();
    })
  };
  return { controller, edits, listeners };
}

/**
 * Provides a test controller to `children` the way the page does: a change in the controller renders the children again with the
 * new answers. (A controller on its own is a plain object, so a control rendered under it would not notice its own edit.)
 */
export function LiveController({
  kit,
  children
}: {
  kit: ReturnType<typeof makeController>;
  children: ReactNode;
}) {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    kit.listeners.add(bump);
    return () => void kit.listeners.delete(bump);
  }, [kit]);
  return (
    <OverviewEditContext.Provider value={{ ...kit.controller }}>
      {children}
    </OverviewEditContext.Provider>
  );
}
