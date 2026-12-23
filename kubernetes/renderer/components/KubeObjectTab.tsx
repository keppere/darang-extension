import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { closeTabs, readTabPayload } from '@host/renderer/tabs';
import { setKubeView as setView } from '../kubeTabs';
import { stringify } from 'yaml';
import { kubeApi } from '../kube.api';
import { useKubeStore } from '../kube.store';
import type { KubeTab } from '../kubeTabs';
import type { KubeTableResult } from '@ext/kubernetes/shared/types';
import { KubeKindIcon } from '../kubeIcons';
import { openKubeLink, openKubeLogs, openKubeShell } from '../openKubeObject';
import { openKubeForwards } from '../openKubeTool';
import {
  cordonNode,
  deleteObject,
  deleteSecretKey,
  drainNode,
  restartObject,
  scaleObject,
  setSecretKey
} from '../changeObject';
import { KubeYamlView } from './KubeYamlView';
import { KubeCrForm } from './KubeCrForm';
import { crEditorFor } from '../crd/registry';
import { summarizeObject } from '../objectSummary';
import { useKubeZone } from '../kubeTime';
import { useKubeObjectWatch } from '../useKubeObjectWatch';
import { useReReadOnRecovery } from '../useReReadOnRecovery';
import {
  forgetViewState,
  objectCacheKey,
  readCachedObject,
  rememberEvents,
  savedScroll,
  saveScroll
} from '../objectViewCache';
import { useKubeTabStatusStore } from '../kubeTabStatus.store';
import { KubeOverviewSections } from './KubeOverviewSections';
import { ObjectActionBar } from './ObjectActionBar';
import { availableActions, type ObjectActionId } from '../objectActions';
import { KubeTabHeader } from './KubeTabHeader';
import { Dialog } from '@host/renderer/ui';
import { useKubeEditDraftStore } from '../kubeEditDraft.store';
import { KubeApplyReview } from './KubeApplyReview';
import { OverviewEditContext } from './edit/editContext';
import { EditBar } from './edit/EditBar';
import { useOverviewDraft } from './edit/useOverviewDraft';
import { draftFromYaml, keepBases } from '../editing';
import { errorMessage } from '@shared/utils/errors';

type View = Exclude<NonNullable<KubeTab['kubeView']>, 'events'>;
const VIEWS: Array<[View, string]> = [
  ['overview', 'Overview'],
  ['yaml', 'YAML']
];

/**
 * One object: what it is and how it is doing, its YAML (Secret values masked), and the
 * changes that can be made to it (edit, scale, restart, cordon, drain, delete), each behind the cluster's guards.
 * Follows the cluster in real time via useKubeObjectWatch.
 */
export function KubeObjectTab({ tab, isActive }: { tab: KubeTab; isActive: boolean }) {
  const clusterId = tab.kubeClusterId ?? '';
  const ref = tab.kubeObject;
  const cluster = useKubeStore(s => s.clusters.find(c => c.id === clusterId));
  // 'events' is no tab any more: the Events section ends the Overview, and a menu or an old session that asks
  // for it lands there.
  const wantsEvents = tab.kubeView === 'events';
  const view: View = tab.kubeView === 'events' ? 'overview' : (tab.kubeView ?? 'overview');
  const scrollToEvents = useRef(false);
  useEffect(() => {
    if (!wantsEvents) return;
    scrollToEvents.current = true;
    setView(tab.id, 'overview');
  }, [wantsEvents, tab.id]);

  // Watch the object in real time
  const {
    object,
    live,
    reconnecting,
    deleted,
    loading: watchLoading,
    error: watchError,
    reload
  } = useKubeObjectWatch(clusterId, ref);

  useReReadOnRecovery(clusterId, reload);

  // The status bar follows whether the object watch is live, reconnecting, or deleted.
  useEffect(() => {
    useKubeTabStatusStore.getState().publish(tab.id, {
      type: 'object',
      live,
      reconnecting,
      deleted
    });
  }, [tab.id, live, reconnecting, deleted]);
  useEffect(() => () => useKubeTabStatusStore.getState().clear(tab.id), [tab.id]);

  // A page that comes back from cold starts from the events it last had; the read below replaces them.
  const cacheKey = ref ? objectCacheKey(clusterId, ref) : '';
  const [events, setEvents] = useState<KubeTableResult | null>(() =>
    cacheKey ? (readCachedObject(cacheKey)?.events ?? null) : null
  );
  const [eventsLoading, setEventsLoading] = useState(false);
  const [error, setError] = useState('');
  const [revealed, setRevealed] = useState<Record<string, string>>({});
  /** The progress of a drain that is waiting for pods, line by line. */
  const [drainLines, setDrainLines] = useState<string[]>([]);
  const stopDrain = useRef<(() => void) | null>(null);
  const drainPanel = useRef<HTMLDivElement>(null);

  // The panel is short: it follows the newest line, so the summary at the end is the one in view.
  useEffect(() => {
    const panel = drainPanel.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [drainLines]);

  /** One Secret key being added or changed. */
  const [secretEdit, setSecretEdit] = useState<{
    key: string;
    value: string;
    isNew: boolean;
  } | null>(null);
  /** A change is under way: its buttons wait, so one click is one change. */
  const [busy, setBusy] = useState<string | null>(null);

  // A value the person asked to see is on screen while this tab is: another tab in front hides it again.
  if (!isActive && Object.keys(revealed).length > 0) setRevealed({});

  // The manifest as the cluster has it now. The YAML view and the Overview's edits are both drafts over it, so a live update never
  // overwrites what was typed.
  const yaml = useMemo(() => (object ? stringify(object) : ''), [object]);

  // Events are read for this object, and again when the object updates: each read starts from here, in the same render.
  const [eventsFor, setEventsFor] = useState<{
    clusterId: string;
    ref: typeof ref;
    object: typeof object;
  } | null>(null);
  if (eventsFor?.clusterId !== clusterId || eventsFor.ref !== ref || eventsFor.object !== object) {
    setEventsFor({ clusterId, ref, object });
    if (ref && clusterId) setEventsLoading(true);
  }
  useEffect(() => {
    if (!ref || !clusterId) return;
    let current = true;
    void kubeApi
      .events({ id: clusterId, ref })
      .then(table => {
        if (current) {
          setEvents(table);
          rememberEvents(objectCacheKey(clusterId, ref), table);
          setEventsLoading(false);
        }
      })
      .catch(err => {
        if (current) {
          setError(errorMessage(err));
          setEventsLoading(false);
        }
      });
    return () => {
      current = false;
    };
  }, [clusterId, ref, object]);

  // Once the Events section is on screen, bring it into view if it was asked for.
  useEffect(() => {
    if (!scrollToEvents.current || view !== 'overview' || !object) return;
    const section = document.querySelector(`[data-kube-events="${tab.id}"]`);
    if (!section) return;
    scrollToEvents.current = false;
    section.scrollIntoView({ block: 'start' });
  }, [view, object, events, tab.id]);

  /** Run one change; reload the object if it was made. Only one at a time. */
  const change = useCallback(
    async (name: string, run: () => Promise<boolean>): Promise<void> => {
      setBusy(name);
      try {
        if (await run()) await reload();
      } finally {
        setBusy(null);
      }
    },
    [reload]
  );
  const idle = busy === null;

  const crEditor = ref ? crEditorFor(ref) : undefined;
  const views: Array<[View, string]> = crEditor
    ? [VIEWS[0], ['form', 'Settings'], ...VIEWS.slice(1)]
    : VIEWS;

  const zone = useKubeZone();
  const summary = useMemo(() => summarizeObject(object, zone), [object, zone]);
  const locked = !!cluster?.readOnly;
  const lockedTitle = locked ? 'This cluster is read-only' : undefined;

  const spec = (object as { spec?: { replicas?: number; unschedulable?: boolean } } | null)?.spec;
  const replicas = typeof spec?.replicas === 'number' ? spec.replicas : undefined;
  const cordoned = spec?.unschedulable === true;

  const handleOpenLink = useCallback(
    (link: { kind: string; name: string; namespace?: string }) =>
      void openKubeLink(clusterId, link, ref?.namespace),
    [clusterId, ref?.namespace]
  );

  const actions = useMemo(() => {
    if (!ref) return [];
    return availableActions(ref, object, cluster).map(action => ({
      ...action,
      // A deleted object cannot be changed again (a second Delete would only be refused); Refresh reads it again.
      disabled: action.disabled || ((!idle || deleted) && action.id !== 'refresh'),
      reason:
        deleted && action.id !== 'refresh' && !action.disabled
          ? 'This object no longer exists'
          : action.reason,
      loading: action.id === 'refresh' ? watchLoading : busy === action.id
    }));
  }, [ref, object, cluster, idle, deleted, busy, watchLoading]);

  const handleAction = useCallback(
    (actionId: ObjectActionId) => {
      if (!ref) return;
      switch (actionId) {
        case 'logs':
          openKubeLogs(clusterId, ref);
          break;
        case 'shell':
          openKubeShell(clusterId, ref);
          break;
        case 'port-forward':
          openKubeForwards(clusterId, ref);
          break;
        case 'scale':
          void change('scale', () => scaleObject(clusterId, ref, replicas));
          break;
        case 'restart':
          void change('restart', () => restartObject(clusterId, ref));
          break;
        case 'cordon':
          void change('cordon', () => cordonNode(clusterId, ref, !cordoned));
          break;
        case 'drain':
          setDrainLines([]);
          void change('drain', () =>
            drainNode(clusterId, ref, {
              onLine: line => setDrainLines(lines => [...lines, line].slice(-200)),
              onStart: stop => (stopDrain.current = stop)
            })
          );
          break;
        case 'edit':
          setView(tab.id, 'yaml');
          break;
        case 'delete':
          setBusy('delete');
          void deleteObject(clusterId, ref)
            .then(done => done && closeTabs([tab.id]))
            .finally(() => setBusy(null));
          break;
        case 'refresh':
          void reload();
          break;
      }
    },
    [clusterId, ref, replicas, cordoned, tab.id, change, reload]
  );

  // The edits of the Overview (double click on a value). They stay in the page until Save or Discard, whichever view is showing.
  const editBlock = !object
    ? 'The object is still loading'
    : deleted
      ? 'This object was deleted from the cluster'
      : watchLoading
        ? 'The object is being read again'
        : locked
          ? 'This cluster is read-only'
          : !idle
            ? 'A change is under way'
            : ref?.kind === 'Secret' || (ref?.group === '' && ref.resource === 'secrets')
              ? 'A Secret is edited one key at a time'
              : ref?.kind === 'Event'
                ? 'Events cannot be edited'
                : undefined;
  const draft = useOverviewDraft({
    tabId: tab.id,
    object,
    kind: ref?.kind,
    enabled: !editBlock,
    disabledReason: editBlock
  });
  const [saving, setSaving] = useState(false);
  const proposed = useMemo(
    () => (draft.dirty ? draft.proposedYaml(yaml) : { yaml, stale: [] as string[] }),
    [draft, yaml]
  );
  // Where the person was: a tab that went cold is built again, and must come back scrolled where it was left. What is saved is only
  // what is scrolled after the position was put back (the content is short while it builds, and the browser clamps the offset).
  const scroller = useRef<HTMLDivElement>(null);
  const placedView = useRef<string | null>(null);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !object || placedView.current === view) return;
    placedView.current = view;
    box.scrollTop = savedScroll(tab.id, view);
  }, [view, object, tab.id]);
  const onScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (placedView.current === view) saveScroll(tab.id, view, event.currentTarget.scrollTop);
    },
    [tab.id, view]
  );

  // The draft is kept in a store, so a tab that goes cold and comes back still has its edits, and closing the tab asks first
  // (`guardUnsavedRowChanges`). Only a tab that is really gone takes its draft with it.
  useEffect(
    () => () => {
      if (readTabPayload(tab.id, 'kube-object') === undefined) {
        useKubeEditDraftStore.getState().clear(tab.id);
        forgetViewState(tab.id);
      }
    },
    [tab.id]
  );

  if (!ref) return null;

  /** Change a key: its value is asked for (this one key, on purpose) and put in the editor. */
  const editSecretKey = async (key: string) => {
    try {
      const value =
        key in revealed ? revealed[key] : await kubeApi.revealSecret({ id: clusterId, ref, key });
      setSecretEdit({ key, value, isNew: false });
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const reveal = async (key: string) => {
    try {
      const value = await kubeApi.revealSecret({ id: clusterId, ref, key });
      setRevealed(r => ({ ...r, [key]: value }));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const saveSecretKey = async () => {
    if (!secretEdit || !secretEdit.key.trim() || !idle) return;
    await change('secret', async () => {
      const done = await setSecretKey(clusterId, ref, secretEdit.key.trim(), secretEdit.value);
      if (done) setSecretEdit(null);
      return done;
    });
  };

  const deleteSecretKeyAction = async (key: string) => {
    await change('secret', () => deleteSecretKey(clusterId, ref, key));
  };

  const displayError = error || watchError;

  return (
    <div className="bg-bg-base flex h-full w-full min-w-0 flex-col">
      <KubeTabHeader
        icon={
          <KubeKindIcon kind={ref.kind} group={ref.group} size={15} className="text-text-muted" />
        }
        title={ref.name}
        kindBadge={ref.kind}
        secondaryInfo={[ref.namespace, cluster?.name].filter(Boolean).join(' · ')}
        alert={
          deleted ? (
            <span className="border-error text-error rounded border px-1.5 text-[10px] leading-4">
              Deleted
            </span>
          ) : undefined
        }
        readOnly={cluster?.readOnly}
        actions={<ObjectActionBar actions={actions} onAction={handleAction} />}
      />

      <div
        className="border-border flex h-9 shrink-0 items-stretch gap-1 border-b px-3"
        role="tablist"
        aria-label="View"
      >
        {views.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={view === id}
            className={`-mb-px border-b-2 px-3 text-xs ${view === id ? 'border-accent text-text-primary' : 'text-text-muted hover:text-text-primary border-transparent'}`}
            onClick={() => setView(tab.id, id)}
          >
            {label}
            {id === 'overview' && draft.dirty && (
              <span
                role="img"
                aria-label="Unsaved changes"
                className="bg-accent ml-1.5 inline-block h-1.5 w-1.5 rounded-full"
              />
            )}
          </button>
        ))}
      </div>

      {deleted && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          This object was deleted from the cluster.
        </div>
      )}

      {displayError && (
        <div className="text-error bg-error-muted border-border-subtle border-b px-4 py-2 text-xs">
          {displayError}
        </div>
      )}

      <OverviewEditContext.Provider value={draft.controller}>
        {(draft.dirty || draft.invalid) && (
          <EditBar
            count={draft.count}
            summary={draft.summary}
            conflicts={draft.conflicts.length}
            stale={proposed.stale.length}
            invalid={draft.invalid}
            onDiscard={draft.discard}
            onApply={() => setSaving(true)}
          />
        )}
        <div
          ref={scroller}
          onScroll={onScroll}
          className="selectable min-h-0 flex-1 overflow-y-auto"
        >
          {view === 'overview' && (
            <KubeOverviewSections
              clusterId={clusterId}
              refObj={ref}
              object={object}
              summary={summary}
              cluster={cluster}
              events={events}
              tabId={tab.id}
              eventsLoading={eventsLoading}
              onOpenLink={handleOpenLink}
              revealed={revealed}
              setRevealed={setRevealed}
              secretEdit={secretEdit}
              setSecretEdit={setSecretEdit}
              editSecretKey={editSecretKey}
              revealSecretKey={reveal}
              saveSecretKey={saveSecretKey}
              deleteSecretKeyAction={deleteSecretKeyAction}
              drainLines={drainLines}
              stopDrainRef={stopDrain}
              drainPanelRef={drainPanel}
              busy={busy}
              locked={locked}
              lockedTitle={lockedTitle}
            />
          )}

          {view === 'form' && crEditor && ref && (
            <KubeCrForm
              clusterId={clusterId}
              object={ref}
              editor={crEditor}
              yaml={yaml}
              parsed={object}
              locked={locked}
              onReview={form => {
                // The form's manifest becomes the draft, so the bar, the YAML view and the review all see it.
                const made = draftFromYaml(yaml, form);
                if (!made.ok) {
                  setError(made.message);
                  return;
                }
                setError('');
                useKubeEditDraftStore
                  .getState()
                  .update(tab.id, current => keepBases(made.draft, current));
                useKubeEditDraftStore.getState().setYaml(tab.id, null);
                setSaving(true);
              }}
              onChanged={() => void reload()}
            />
          )}

          {view === 'yaml' && <KubeYamlView tabId={tab.id} liveYaml={yaml} blocked={editBlock} />}
        </div>
      </OverviewEditContext.Provider>

      <Dialog
        isOpen={saving}
        onClose={() => setSaving(false)}
        title={`Review the changes to ${ref.name}`}
        size="xl"
        closeOnOverlayClick={false}
      >
        <div className="h-[60vh]">
          {saving && (
            <KubeApplyReview
              clusterId={clusterId}
              object={ref}
              original={yaml}
              proposed={proposed.yaml}
              conflicts={draft.conflicts.length}
              onCancel={() => setSaving(false)}
              onApplied={() => {
                setSaving(false);
                draft.discard();
                void reload();
              }}
            />
          )}
        </div>
      </Dialog>
    </div>
  );
}
