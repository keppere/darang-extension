export interface TriggerPreviewArgs {
  triggerName: string;
  timing: string;
  event: string;
  /** Dialects with `multipleEvents` (T-SQL): every event the trigger fires on. */
  events?: string[];
  table: string;
  body: string;
  database: string;
  schema?: string;
  definer?: string;
  orderType?: string;
  orderAnchor?: string;
  level?: string;
  condition?: string;
  /** `UPDATE OF col1, col2` — the column list that narrows an UPDATE trigger.
   *  Ignored for a non-UPDATE event and by dialects without the clause. */
  updateOfColumns?: string[];
}

/**
 * Per-dialect description of which Trigger Editor features/fields/options exist. Replaces
 * scattered `dialect === 'x'` checks in TriggerEditor.tsx with one object the component reads —
 * mirroring the same pattern as src/dialects/table-editor.
 */
export interface TriggerEditorCapabilities {
  /** 'function-call': the trigger invokes a pre-existing function, selected from a dropdown
   *  (Postgres's `EXECUTE FUNCTION fn()`). 'inline-procedural': the trigger body is inline SQL
   *  the user writes directly (inline `BEGIN ... END`, as in file engines). */
  bodyModel: 'inline-procedural' | 'function-call';
  /** Label for the editor tab: "Trigger Body" vs "Trigger Function Call". */
  bodyTabLabel: string;
  /** Helper text shown above the Monaco editor for the body/function-call tab. */
  bodyHelpText: string;
  /** Prefilled body text for a brand-new trigger. */
  defaultBodyTemplate: string;
  /** Whether the dialect supports FOLLOWS/PRECEDES relative ordering against a sibling trigger on the same
   *  table/timing/event. */
  supportsOrdering: boolean;
  /** Whether a trigger can fire before the change. */
  supportsBeforeTiming: boolean;
  /** Extra BEFORE/AFTER timing options beyond the universal two (e.g. Postgres's or file engines'
   *  INSTEAD OF, valid on updatable views). */
  extraTimingOptions: string[];
  /** Extra INSERT/UPDATE/DELETE event options beyond the universal three (e.g. Postgres's
   *  TRUNCATE). */
  extraEventOptions: string[];
  /** Whether ROW vs STATEMENT level is a real, user-selectable choice (Postgres). Row-only
   *  triggers are always row-level, so the Level field is hidden rather than offered as a
   *  no-op dropdown. */
  supportsLevel: boolean;
  /** Whether a WHEN (condition) clause is supported (Postgres, file engines). */
  supportsWhenCondition: boolean;
  /** Whether the dialect supports a DEFINER clause and FOLLOWS/PRECEDES-relative Execution Order fields. */
  supportsDefiner: boolean;
  /** Whether multiple DML events can be selected for a single trigger (T-SQL: INSERT, UPDATE, DELETE). */
  multipleEvents?: boolean;
  /** Read-only metadata fields to show on the Status tab in edit mode — populated from
   *  `information_schema.triggers` on servers that expose it, which has no equivalent on Postgres or file engines. */
  metadataFields: ('definer' | 'created' | 'actionOrder' | 'sqlMode')[];
  /** Builds the CREATE TRIGGER preview SQL shown on the "SQL Preview" tab. */
  buildPreviewSql(args: TriggerPreviewArgs): string;
}
