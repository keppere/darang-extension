import { useCallback, useState } from 'react';
import { useKubeEditDraftStore } from '../kubeEditDraft.store';
import {
  applyDraft,
  draftFromYaml,
  emptyDraft,
  keepBases,
  textMeansDraft,
  type Draft
} from '../editing';
import { YamlBox } from './YamlBox';

const EMPTY: Draft = emptyDraft();

/**
 * The manifest of one object as an editor. It is open for editing from the start; typing never sends anything. What is typed is read as
 * edits (`draftFromYaml`) into the same draft the Overview writes to, so the two views show one set of changes, and the page's bar
 * (Discard, Apply…) appears once there is one. The text itself is kept as typed while it still means that draft (comments and spacing
 * included), and is rebuilt from the draft when the cluster or the Overview changed it.
 */
export function KubeYamlView({
  tabId,
  liveYaml,
  blocked
}: {
  tabId: string;
  /** The manifest as the cluster has it now (as shown: Secret values masked, bookkeeping dropped). */
  liveYaml: string;
  /** Why the manifest cannot be edited now (a read-only cluster, a Secret…); absent when it can. */
  blocked?: string;
}) {
  const stored = useKubeEditDraftStore(s => s.yaml[tabId]);
  const draft = useKubeEditDraftStore(s => s.drafts[tabId]) ?? EMPTY;
  const readOnly = blocked !== undefined;

  const [text, setText] = useState(() => {
    if (stored && (stored.error || textMeansDraft(liveYaml, stored.text, draft)))
      return stored.text;
    return applyDraft(liveYaml, draft).yaml;
  });

  // The cluster moved, the Overview edited, or Discard cleared the draft: show what the draft makes of the manifest now. Text that
  // still means the draft, and text that is not valid yet (the person is in the middle of typing it), are left alone.
  const [seen, setSeen] = useState<{
    liveYaml: string;
    draft: typeof draft;
    stored: typeof stored;
    text: string;
  } | null>(null);
  if (
    !seen ||
    seen.liveYaml !== liveYaml ||
    seen.draft !== draft ||
    seen.stored !== stored ||
    seen.text !== text
  ) {
    setSeen({ liveYaml, draft, stored, text });
    if (!stored?.error && !textMeansDraft(liveYaml, text, draft)) {
      setText(applyDraft(liveYaml, draft).yaml);
    }
  }

  const onType = useCallback(
    (next: string) => {
      if (readOnly) return;
      setText(next);
      const store = useKubeEditDraftStore.getState();
      const result = draftFromYaml(liveYaml, next);
      if (!result.ok) {
        store.setYaml(tabId, { text: next, error: result.message });
        return;
      }
      // A text that already means the draft leaves it as it is, with the shape its entries were written in.
      store.update(tabId, current =>
        textMeansDraft(liveYaml, next, current) ? current : keepBases(result.draft, current)
      );
      // Text that is not the manifest as it stands (edits, or only comments and spacing) is kept to be restored; the manifest itself is not.
      store.setYaml(tabId, next === liveYaml ? null : { text: next });
    },
    [readOnly, tabId, liveYaml]
  );

  return (
    <div className="flex h-full min-h-[200px] flex-col">
      {readOnly && blocked && (
        <div className="text-text-muted border-border-subtle shrink-0 border-b px-4 py-1.5 text-xs">
          Read-only: {blocked}
        </div>
      )}
      <div className="min-h-0 flex-1">
        <YamlBox
          value={text}
          onChange={readOnly ? undefined : onType}
          readOnly={readOnly}
          label="Object YAML"
          exposeAs="e2eKubeYaml"
        />
      </div>
    </div>
  );
}
