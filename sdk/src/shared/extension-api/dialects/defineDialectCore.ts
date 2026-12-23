import type { DialectId } from '@shared/types/connection.types';
import type { DialectCore, DialectCoreCaps } from './core';
import type { ConnectionCapabilities } from './connection';
import type { ExportCapabilities } from './export';
import type { QueryExecutionCapabilities } from './queryExecution';
import { defaultConnectionCapabilities } from './defaults/connection';
import { defaultExportCapabilities } from './defaults/export';
import { defaultIntrospectionLog } from './defaults/introspectionLog';
import { defaultQueryExecution } from './defaults/queryExecution';
import { defaultSchemaCapabilities } from './defaults/schema';
import { defaultSqlSyntaxCapabilities } from './defaults/sqlSyntax';
import { defaultTableEditorCapabilities } from './defaults/tableEditor';
import { defaultTriggerEditorCapabilities } from './defaults/triggerEditor';
import { defaultViewEditorCapabilities } from './defaults/viewEditor';

/**
 * What a dialect leaves out: nested plain objects may be partial too. Functions, arrays, RegExps, variant objects (a
 * `kind` field) and type specs (a `type` field, e.g. `defaultNewColumnType`) are whole values a pack replaces, never
 * merged into: `{ type: 'NVARCHAR' }` must not pick up the default's `length`.
 */
export type DeepPartial<T> = T extends (...args: never[]) => unknown
  ? T
  : T extends readonly unknown[] | RegExp
    ? T
    : T extends { readonly kind: string } | { readonly type: string }
      ? T
      : T extends object
        ? { readonly [K in keyof T]?: DeepPartial<T[K]> }
        : T;

type PartialExcept<T, K extends keyof T> = DeepPartial<Omit<T, K>> & Pick<T, K>;

/** The capability areas every dialect fills in itself: they have no value that would be right for another dialect. */
type RequiredAreas = 'connectionDefaults' | 'terminology';

/**
 * Areas with a host default. A field with no safe "off" or "generic" value stays required: what a connection is
 * (`connectionShape`), whether the grid writes rows (`rowModel`), and which dialects its DDL targets.
 */
interface DefaultedAreas {
  readonly connection: PartialExcept<ConnectionCapabilities, 'connectionShape'>;
  readonly schema?: DeepPartial<DialectCoreCaps['schema']>;
  readonly sqlSyntax?: DeepPartial<DialectCoreCaps['sqlSyntax']>;
  readonly tableEditor?: DeepPartial<DialectCoreCaps['tableEditor']>;
  readonly triggerEditor?: DeepPartial<DialectCoreCaps['triggerEditor']>;
  readonly viewEditor?: DeepPartial<DialectCoreCaps['viewEditor']>;
  readonly export: PartialExcept<ExportCapabilities, 'ddlTargetDialects'>;
  readonly queryExecution: PartialExcept<QueryExecutionCapabilities, 'rowModel'>;
  readonly introspectionLog?: DeepPartial<DialectCoreCaps['introspectionLog']>;
}

export type DialectCoreCapsInput<D extends string = DialectId> = Pick<
  DialectCoreCaps<D>,
  RequiredAreas
> &
  DefaultedAreas;

/** What a dialect pack writes: its own capabilities; the host fills in the rest (`defineDialectCore`). */
export type DialectCoreInput<D extends string = DialectId> = Omit<DialectCore<D>, 'caps'> & {
  readonly caps: DialectCoreCapsInput<D>;
};

/**
 * The host's value for every capability a dialect leaves out. Each means "not supported" or "the generic behaviour";
 * a guard-type default is the strict choice (`nativeReadOnlyMode: 'none'` keeps the host's SQL guard on).
 */
export const DEFAULT_CAPS: Omit<DialectCoreCaps<string>, RequiredAreas> = {
  connection: defaultConnectionCapabilities,
  schema: defaultSchemaCapabilities,
  sqlSyntax: defaultSqlSyntaxCapabilities,
  tableEditor: defaultTableEditorCapabilities,
  triggerEditor: defaultTriggerEditorCapabilities,
  viewEditor: defaultViewEditorCapabilities,
  export: defaultExportCapabilities,
  queryExecution: defaultQueryExecution,
  introspectionLog: defaultIntrospectionLog
};

function isMergeable(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof RegExp) &&
    !('kind' in value) &&
    !('type' in value)
  );
}

/** `override` over `base`, recursing into plain objects only; never mutates either. */
export function mergeCapabilities<T>(base: T, override: DeepPartial<NoInfer<T>> | undefined): T {
  if (override === undefined) return base;
  if (!isMergeable(base) || !isMergeable(override)) return override as T;
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    if (value === undefined) continue;
    merged[key] = mergeCapabilities(base[key], value);
  }
  return merged as T;
}

/** A dialect's complete core: what its pack declares, over `DEFAULT_CAPS`. */
export function defineDialectCore<D extends string = DialectId>(
  input: DialectCoreInput<D>
): DialectCore<D> {
  const { caps } = input;
  return {
    ...input,
    caps: {
      connectionDefaults: caps.connectionDefaults,
      terminology: caps.terminology,
      connection: mergeCapabilities(DEFAULT_CAPS.connection, caps.connection),
      schema: mergeCapabilities(DEFAULT_CAPS.schema, caps.schema),
      sqlSyntax: mergeCapabilities(DEFAULT_CAPS.sqlSyntax, caps.sqlSyntax),
      tableEditor: mergeCapabilities(DEFAULT_CAPS.tableEditor, caps.tableEditor),
      triggerEditor: mergeCapabilities(DEFAULT_CAPS.triggerEditor, caps.triggerEditor),
      viewEditor: mergeCapabilities(DEFAULT_CAPS.viewEditor, caps.viewEditor),
      export: mergeCapabilities(DEFAULT_CAPS.export, caps.export),
      queryExecution: mergeCapabilities(DEFAULT_CAPS.queryExecution, caps.queryExecution),
      introspectionLog: mergeCapabilities(DEFAULT_CAPS.introspectionLog, caps.introspectionLog)
    }
  };
}

/** The type a pack's own value for one capability area has: what it declares, the rest from `DEFAULT_CAPS`. */
export type CapsInput<K extends keyof DialectCoreCapsInput> = NonNullable<DialectCoreCapsInput[K]>;
