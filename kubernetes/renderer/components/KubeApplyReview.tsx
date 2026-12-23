import { useEffect, useMemo, useState } from 'react';
import { parseDocument } from 'yaml';
import { Button } from '@host/renderer/ui';
import { kubeApi } from '../kube.api';
import { confirmChange, sendChange } from '../changeObject';
import type { KubeObjectRef } from '@ext/kubernetes/shared/types';
import { YamlDiff } from './YamlBox';
import { errorMessage } from '@shared/utils/errors';

type Phase = 'checking' | 'reviewing' | 'applying' | 'failed';

/**
 * The manifest as the diff shows it. The cluster's answer carries no `managedFields` (bookkeeping the person never wrote), so the
 * side that is "now" drops them too, or the whole block would show as removed. Only the picture changes: the patch is built from
 * the text the page gave.
 */
export function withoutManagedFields(yaml: string): string {
  try {
    const doc = parseDocument(yaml);
    if (doc.errors.length > 0 || !doc.hasIn(['metadata', 'managedFields'])) return yaml;
    doc.deleteIn(['metadata', 'managedFields']);
    return doc.toString({ lineWidth: 0 });
  } catch {
    return yaml;
  }
}

/**
 * The second half of changing an object: ask the server what it would make of `proposed` (a dry run, so defaults and
 * admission are in the answer), show that against what the object is now, and apply only after the person confirms.
 * Apply… opens it in a dialog, from the Overview, the YAML view or the form; it fills whatever box it is given. The diff is `YamlDiff`,
 * the same component the Create, Helm and Compare tabs show.
 */
export function KubeApplyReview({
  clusterId,
  object,
  original,
  proposed,
  conflicts,
  onApplied,
  onCancel
}: {
  clusterId: string;
  object: KubeObjectRef;
  /** The manifest as it is now (as shown: bookkeeping dropped); the patch is built from it. */
  original: string;
  /** The manifest the person wants. */
  proposed: string;
  /** Number of values the cluster changed after editing began. */
  conflicts?: number;
  onApplied: () => void;
  onCancel: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('checking');
  const [error, setError] = useState('');
  /** What the server would store. */
  const [answer, setAnswer] = useState('');

  // New text to check starts over from "checking", in the same render.
  const [checked, setChecked] = useState({ clusterId, object, original, proposed });
  if (
    checked.clusterId !== clusterId ||
    checked.object !== object ||
    checked.original !== original ||
    checked.proposed !== proposed
  ) {
    setChecked({ clusterId, object, original, proposed });
    setPhase('checking');
    setError('');
  }

  // The dry run. A result that arrives after the effect was cleaned up (a remount, new text) is dropped.
  useEffect(() => {
    let current = true;
    kubeApi
      .write({
        id: clusterId,
        action: { type: 'apply', ref: object, yaml: proposed, original, dryRun: true }
      })
      .then(result => {
        if (!current) return;
        setAnswer(withoutManagedFields(result.yaml ?? ''));
        setPhase('reviewing');
      })
      .catch(err => {
        if (!current) return;
        setError(errorMessage(err));
        setPhase('failed');
      });
    return () => {
      current = false;
    };
  }, [clusterId, object, original, proposed]);

  const shownNow = useMemo(() => withoutManagedFields(original), [original]);
  const diffShown = phase === 'reviewing' || phase === 'applying';
  const hasConflicts = (conflicts ?? 0) > 0;
  const applyLabel = hasConflicts ? 'Overwrite and apply' : 'Apply';

  const apply = async () => {
    const asked = await confirmChange(clusterId, {
      title: `Apply changes to ${object.kind ?? object.resource} ${object.name}?`,
      message: 'The changes are applied to the cluster as you reviewed them.',
      confirmText: applyLabel
    });
    if (!asked) return;
    setPhase('applying');
    try {
      const done = await sendChange(
        clusterId,
        { type: 'apply', ref: object, yaml: proposed, original, dryRun: false },
        asked.confirm
      );
      if (done) onApplied();
      else setPhase('reviewing');
    } catch (err) {
      // `sendChange` shows the cluster's refusal itself; anything else must not leave the review spinning.
      setError(errorMessage(err));
      setPhase('reviewing');
    }
  };

  const unchanged = phase === 'reviewing' && answer.trim() === shownNow.trim();

  return (
    <div className="flex h-full min-h-[200px] flex-col">
      <div className="border-border-subtle flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        <span className="text-text-muted text-xs">
          {phase === 'checking'
            ? 'Asking the cluster what it would make of this…'
            : phase === 'failed'
              ? 'The cluster would not accept this'
              : unchanged
                ? 'The cluster would not change anything'
                : 'What the cluster would make of it (left: now, right: after)'}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <Button size="sm" onClick={onCancel} disabled={phase === 'applying'}>
            {phase === 'failed' ? 'Back' : 'Cancel'}
          </Button>
          {phase !== 'failed' && (
            <Button
              size="sm"
              variant="primary"
              onClick={() => void apply()}
              disabled={phase === 'checking' || unchanged}
              loading={phase === 'applying'}
            >
              {applyLabel}
            </Button>
          )}
        </div>
      </div>
      {error && (
        <div
          role="alert"
          className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs"
        >
          {error}
        </div>
      )}
      {hasConflicts && (
        <div
          role="status"
          className="text-warning bg-warning-muted border-border-subtle border-b px-4 py-2 text-xs"
        >
          The cluster changed{' '}
          {conflicts === 1
            ? '1 value after you started editing it'
            : `${conflicts} values after you started editing them`}
          . Applying puts your value there, replacing the cluster's. The left side of the diff is
          what the cluster has now.
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {diffShown && (
          <div className="absolute inset-0">
            <YamlDiff before={shownNow} after={answer} />
          </div>
        )}
      </div>
    </div>
  );
}
