import type { KubeTab } from './kubeTabs';
import { useKubeLiveStreamsStore } from './kubeLiveStreams.store';
import { useSettingsStore } from '@host/renderer/settings';

/**
 * Tabs the user already agreed to end, so the re-run close does not ask twice, and when. An answer holds for a short while and
 * is not forgotten when a re-run finds nothing to ask: another guard (unsaved rows, a transaction) may stop that same close for
 * its own question, and the re-run after that must not ask this one again.
 */
const confirmed = new Map<string, number>();
const CONFIRMED_FOR_MS = 60_000;

function isConfirmed(id: string): boolean {
  const at = confirmed.get(id);
  if (at === undefined) return false;
  if (Date.now() - at <= CONFIRMED_FOR_MS) return true;
  confirmed.delete(id);
  return false;
}
/** Tabs a confirm is already showing for: a second close click must not stack another. */
const pending = new Set<string>();

/**
 * Ask before a close ends a live Kubernetes shell or cluster terminal (the command running in it stops with the tab).
 * The same contract as `guardSshClose`: true when the close must wait for the answer and `proceed` re-runs it, false when
 * there is nothing to ask. It follows the terminals' "Don't ask again" setting (`terminalConfirmClose`).
 */
export function guardKubeStreamClose(closing: readonly KubeTab[], proceed: () => void): boolean {
  const live = useKubeLiveStreamsStore.getState().live;
  const asking =
    useSettingsStore.getState().terminalConfirmClose === 'off'
      ? []
      : closing.filter(t => live[t.id] && !isConfirmed(t.id));
  if (asking.length === 0) return false;
  if (asking.some(t => pending.has(t.id))) return true;
  for (const t of asking) pending.add(t.id);

  const one = asking.length === 1;
  // The dialogs load on first use: this module is registered at startup, which must load in plain Node (registry.test.ts).
  void import('@host/renderer/dialogs')
    .then(({ hostDialogs }) =>
      hostDialogs.confirm({
        title: one
          ? `End the ${live[asking[0].id]} in "${asking[0].title}"?`
          : `End ${asking.length} live sessions?`,
        message: one
          ? 'Closing ends the session. Anything still running in it is stopped.'
          : `Closing ends ${asking.length} sessions (${asking.map(t => t.title).join(', ')}). Anything still running in them is stopped.`,
        confirmText: 'Close and stop',
        cancelText: 'Keep open',
        isDangerous: true,
        checkbox: {
          label: "Don't ask again",
          onConfirm: checked => {
            if (checked) useSettingsStore.getState().setSetting('terminalConfirmClose', 'off');
          }
        }
      })
    )
    .then(ok => {
      for (const t of asking) pending.delete(t.id);
      if (!ok) return;
      for (const t of asking) confirmed.set(t.id, Date.now());
      proceed();
    })
    .catch(() => {
      for (const t of asking) pending.delete(t.id);
    });
  return true;
}

export function __resetKubeCloseGuardForTests(): void {
  confirmed.clear();
  pending.clear();
}
