import { useCallback, useMemo } from 'react';
import { useKubeEditDraftStore } from '@ext/kubernetes/renderer/kubeEditDraft.store';
import {
  applyDraft,
  describeChanges,
  detectConflicts,
  dirtyCount,
  emptyDraft,
  getEntry,
  isDirty,
  pathKey,
  readAt,
  revertEntry,
  setEntry,
  type Draft
} from '@ext/kubernetes/renderer/editing';
import type { OverviewEditController } from './editContext';

export interface OverviewDraft {
  /** What the editable controls of the page talk to. */
  controller: OverviewEditController;
  dirty: boolean;
  count: number;
  /** Paths the cluster changed after the edit on them began. */
  conflicts: string[];
  /** The edits, one line each, for a tooltip. */
  summary: string[];
  discard: () => void;
  /** The YAML typed in the YAML view does not parse: why. The draft is still the last text that did. */
  invalid?: string;
  /** `yaml` (the manifest as shown) with the edits applied; `stale` lists edits whose target is gone. */
  proposedYaml: (yaml: string) => { yaml: string; stale: string[] };
}

const EMPTY_DRAFT: Draft = emptyDraft();

const SHOWN = 80;
const show = (value: unknown): string => {
  const text =
    typeof value === 'symbol' || value === undefined
      ? '(removed)'
      : typeof value === 'object'
        ? JSON.stringify(value)
        : String(value);
  return text.length > SHOWN ? `${text.slice(0, SHOWN)}…` : text;
};

/**
 * The unsaved edits of one object page. Edits go into a draft, never to the cluster; the draft survives live updates of the
 * object and flags any edit whose field the cluster changed meanwhile. `enabled` is false while the page cannot be edited
 * (read-only cluster, a change under way, the YAML editor open, a kind that is never edited here), with `disabledReason`
 * as the sentence to show.
 */
export function useOverviewDraft({
  tabId,
  object,
  kind,
  enabled,
  disabledReason
}: {
  /** The tab the page is in: its draft is kept in `kubeEditDraft.store`, so it survives the tab going cold. */
  tabId: string;
  object: unknown;
  kind?: string;
  enabled: boolean;
  disabledReason?: string;
}): OverviewDraft {
  const draft = useKubeEditDraftStore(s => s.drafts[tabId]) ?? EMPTY_DRAFT;
  const invalid = useKubeEditDraftStore(s => s.yaml[tabId]?.error);
  const setDraft = useCallback(
    (change: (current: Draft) => Draft) => useKubeEditDraftStore.getState().update(tabId, change),
    [tabId]
  );

  const conflicts = useMemo(() => detectConflicts(draft, object), [draft, object]);
  const conflictSet = useMemo(() => new Set(conflicts), [conflicts]);

  // While the typed YAML does not parse, the YAML view holds the text the draft will be rebuilt from: an edit made elsewhere now
  // would be lost on its next keystroke, so the Overview waits until the error is fixed or discarded.
  const controller = useMemo<OverviewEditController>(
    () => ({
      enabled: enabled && !invalid,
      disabledReason: invalid ? 'The YAML has an error: fix or discard it first' : disabledReason,
      valueAt: path => {
        const entry = getEntry(draft, path);
        return entry ? entry.value : readAt(object, path);
      },
      liveAt: path => readAt(object, path),
      isDirty: path => !!getEntry(draft, path),
      isConflict: path => conflictSet.has(pathKey(path)),
      set: (edit, value) =>
        setDraft(current => {
          try {
            return setEntry(current, edit, value, object, kind);
          } catch {
            // A Secret is never edited here: the entry is refused and the draft stays as it was.
            return current;
          }
        }),
      revert: path => setDraft(current => revertEntry(current, path))
    }),
    [draft, object, enabled, disabledReason, invalid, kind, conflictSet, setDraft]
  );

  const discard = useCallback(() => useKubeEditDraftStore.getState().clear(tabId), [tabId]);
  const proposedYaml = useCallback((yaml: string) => applyDraft(yaml, draft), [draft]);
  const summary = useMemo(
    () =>
      describeChanges(draft, object).map(c => `${c.label}: ${show(c.before)} → ${show(c.after)}`),
    [draft, object]
  );

  return {
    controller,
    dirty: isDirty(draft),
    count: dirtyCount(draft),
    conflicts,
    summary,
    invalid,
    discard,
    proposedYaml
  };
}
