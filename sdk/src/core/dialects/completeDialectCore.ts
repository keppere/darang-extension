import type { DialectCore } from '@host/shared/dialects/core';
import {
  DEFAULT_CAPS,
  mergeCapabilities,
  type DeepPartial
} from '@host/shared/dialects/defineDialectCore';
import { defaultTerminology } from '@host/shared/dialects/terminology';
import { isRecord } from '@shared/utils/guards';

const completed = new WeakMap<DialectCore, DialectCore>();

function lacksField(base: unknown, value: unknown): boolean {
  if (value === undefined) return base !== undefined;
  if (!isRecord(base) || !isRecord(value)) return false;
  return Object.keys(base).some(name => lacksField(base[name], value[name]));
}

/** `value` itself when it has every field of `base`, so that a complete area keeps its identity. */
function filled<T>(base: NoInfer<T>, value: T): T {
  return lacksField(base, value) ? mergeCapabilities(base, value as DeepPartial<T>) : value;
}

/**
 * `core` with the host's default for every capability added after its package was built. Packages made before
 * `defineDialectCore` declared complete areas, so nothing else fills in what a newer host reads from them.
 */
export function completeDialectCore(core: DialectCore): DialectCore {
  const known = completed.get(core);
  if (known) return known;
  const { caps } = core;
  const areas = {
    terminology: filled(defaultTerminology, caps.terminology),
    connection: filled(DEFAULT_CAPS.connection, caps.connection),
    schema: filled(DEFAULT_CAPS.schema, caps.schema),
    sqlSyntax: filled(DEFAULT_CAPS.sqlSyntax, caps.sqlSyntax),
    tableEditor: filled(DEFAULT_CAPS.tableEditor, caps.tableEditor),
    triggerEditor: filled(DEFAULT_CAPS.triggerEditor, caps.triggerEditor),
    viewEditor: filled(DEFAULT_CAPS.viewEditor, caps.viewEditor),
    export: filled(DEFAULT_CAPS.export, caps.export),
    queryExecution: filled(DEFAULT_CAPS.queryExecution, caps.queryExecution),
    introspectionLog: filled(DEFAULT_CAPS.introspectionLog, caps.introspectionLog)
  };
  const isComplete = Object.entries(areas).every(
    ([area, value]) => caps[area as keyof typeof areas] === value
  );
  const complete = isComplete ? core : { ...core, caps: { ...caps, ...areas } };
  completed.set(core, complete);
  completed.set(complete, complete);
  return complete;
}
