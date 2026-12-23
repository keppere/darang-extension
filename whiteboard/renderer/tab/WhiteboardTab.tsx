import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type RefObject
} from 'react';
import { Download, AlertTriangle, Lock, RefreshCw } from 'lucide-react';
import { Button, LogoLoader } from '@host/renderer/ui';
import type { MenuItem } from '@host/renderer/ui';
import { useCloudSyncStatus, type HostDocumentTab } from '@host/renderer/cloudDocuments';
import {
  useWhiteboardStore,
  type WhiteboardEntryState
} from '@ext/whiteboard/renderer/whiteboard.store';
import { formatBytesKB, isMac } from '@host/renderer/platform';
import { reloadWhiteboardTab } from '@ext/whiteboard/renderer/useWhiteboardInitializer';
import { saveWhiteboardForUserAction } from '@ext/whiteboard/renderer/whiteboardAutosave';
import type { EditorMode } from '@ext/whiteboard/renderer/core/editorContext';
import { Whiteboard, type WhiteboardProps } from '@ext/whiteboard/renderer/ui/Whiteboard';
import { WhiteboardExportDialog } from './WhiteboardExportDialog';
import {
  registerWhiteboardEditorHooks,
  setWhiteboardInteractionActivity,
  setWhiteboardPointerGestureActive,
  type WhiteboardInteractionActivity
} from './whiteboardEditorBridge';
import { getManagedWhiteboard, type ManagedWhiteboardEntry } from './whiteboardSessionRegistry';

interface WhiteboardControlProps {
  fitInitialViewport?: boolean;
  onInteractionActivityChange?: (activity: WhiteboardInteractionActivity) => void;
}

/**
 * Typed bridge for `Whiteboard` controls props merged in `wb-controls` so this host passes
 * `fitInitialViewport` and `onInteractionActivityChange` cleanly without `any` or casts.
 */
const WhiteboardWithControls: ComponentType<WhiteboardProps & WhiteboardControlProps> = Whiteboard;

interface WhiteboardTabProps {
  tab: Pick<HostDocumentTab, 'id' | 'title' | 'cloudDocumentId'>;
  isActive: boolean;
}

function dispatchCanvasShortcut(canvasArea: HTMLElement, init: KeyboardEventInit): void {
  canvasArea.focus();
  canvasArea.dispatchEvent(
    new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ...init
    })
  );
}

function useWhiteboardMenuEvents(
  containerRef: RefObject<HTMLDivElement | null>,
  isActive: boolean,
  effectiveMode: EditorMode,
  managed: ManagedWhiteboardEntry | undefined
): void {
  useEffect(() => {
    if (!isActive || !managed) return;

    const findCanvasArea = () =>
      containerRef.current?.querySelector<HTMLElement>('[data-testid="whiteboard-canvas-area"]') ??
      null;

    const handleResetZoom = () => {
      const canvasArea = findCanvasArea();
      if (!canvasArea) return;
      dispatchCanvasShortcut(canvasArea, {
        key: '0',
        code: 'Digit0',
        metaKey: isMac,
        ctrlKey: !isMac
      });
    };

    const handleEditAction = (event: Event) => {
      const action = (event as CustomEvent<{ action?: string }>).detail?.action;
      if (!action) return;
      if (action === 'undo') {
        if (effectiveMode !== 'edit') return;
        managed.session.undo();
      } else if (action === 'redo') {
        if (effectiveMode !== 'edit') return;
        managed.session.redo();
      } else if (action === 'delete') {
        if (effectiveMode !== 'edit') return;
        const canvasArea = findCanvasArea();
        if (canvasArea) dispatchCanvasShortcut(canvasArea, { key: 'Backspace', code: 'Backspace' });
      } else if (action === 'selectAll') {
        const canvasArea = findCanvasArea();
        if (canvasArea) {
          dispatchCanvasShortcut(canvasArea, {
            key: 'a',
            code: 'KeyA',
            metaKey: isMac,
            ctrlKey: !isMac
          });
        }
      }
    };

    window.addEventListener('whiteboard:reset-zoom', handleResetZoom);
    window.addEventListener('whiteboard:edit-action', handleEditAction);
    return () => {
      window.removeEventListener('whiteboard:reset-zoom', handleResetZoom);
      window.removeEventListener('whiteboard:edit-action', handleEditAction);
    };
  }, [containerRef, isActive, effectiveMode, managed]);
}

interface WhiteboardStatusChipsProps {
  entry: WhiteboardEntryState | undefined;
  onRetrySave: () => void;
}

function WhiteboardStatusChips({ entry, onRetrySave }: WhiteboardStatusChipsProps) {
  return (
    <div className="pointer-events-none absolute top-3 right-3 z-20 flex max-w-[calc(100%-24px)] flex-wrap items-center justify-end gap-2">
      {entry?.readOnly && (
        <span
          data-testid="whiteboard-readonly-pill"
          className="bg-bg-elevated text-text-secondary border-border pointer-events-auto inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-md"
        >
          <Lock size={11} />
          Read-only
        </span>
      )}

      {entry?.saving && (
        <span className="bg-bg-elevated text-text-muted border-border pointer-events-auto inline-flex items-center rounded-md border px-2 py-1 text-xs shadow-md">
          Saving…
        </span>
      )}

      {entry?.syncBlocked && (
        <span
          data-testid="whiteboard-sync-blocked-badge"
          className="bg-warning-subtle text-warning border-warning-border pointer-events-auto inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-md"
          title="This whiteboard exceeds the 1.8 MB cloud sync limit and is saved on this device only."
        >
          <AlertTriangle size={11} />
          Not syncing ({formatBytesKB(entry.byteLength)} &gt; 1.8 MB)
        </span>
      )}

      {!entry?.syncBlocked && entry?.warnOversize && (
        <span
          data-testid="whiteboard-size-warning-badge"
          className="bg-warning-subtle text-warning border-warning-border pointer-events-auto inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium shadow-md"
          title="Large whiteboards approaching 1.8 MB stop syncing to cloud and stay local only."
        >
          <AlertTriangle size={11} />
          Large board ({formatBytesKB(entry.byteLength)})
        </span>
      )}

      {entry?.saveError && (
        <div
          data-testid="whiteboard-save-error"
          className="bg-error-subtle border-error-border text-error pointer-events-auto flex items-center gap-2 rounded-md border px-2 py-0.5 text-xs shadow-md"
        >
          <span className="max-w-[260px] truncate" title={entry.saveError}>
            Save failed: {entry.saveError}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={onRetrySave}
            data-testid="whiteboard-retry-save-btn"
          >
            Retry
          </Button>
        </div>
      )}
    </div>
  );
}

interface WhiteboardStatusBannersProps {
  tabId: string;
  entry: WhiteboardEntryState | undefined;
}

function WhiteboardStatusBanners({ tabId, entry }: WhiteboardStatusBannersProps) {
  return (
    <>
      {entry?.readOnly && (
        <div
          data-testid="whiteboard-readonly-banner"
          className="bg-warning-subtle border-warning-border text-warning flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
        >
          <Lock size={12} className="shrink-0" />
          <span>
            This whiteboard uses a newer format
            {entry.readOnlyVersion ? ` (v${entry.readOnlyVersion})` : ''}. Editing is disabled so
            newer data is preserved.
          </span>
        </div>
      )}

      {entry?.loadError && (
        <div
          data-testid="whiteboard-load-error-banner"
          className="bg-error-subtle border-error-border text-error flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1.5 text-xs"
        >
          <span>{entry.loadError}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void reloadWhiteboardTab(tabId)}
            data-testid="whiteboard-retry-load-banner-btn"
          >
            Retry
          </Button>
        </div>
      )}
    </>
  );
}

export function WhiteboardTab({ tab, isActive }: WhiteboardTabProps) {
  const entry = useWhiteboardStore(s => s.entries[tab.id]);
  const { hasLoaded: cloudHasLoaded, error: cloudError } = useCloudSyncStatus();
  const [asyncManaged, setAsyncManaged] = useState<{
    tabId: string;
    entry: ManagedWhiteboardEntry;
  } | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const managed =
    getManagedWhiteboard(tab.id) ??
    (asyncManaged?.tabId === tab.id ? asyncManaged.entry : undefined);

  const loadedFlag = Boolean(entry?.loaded);
  useEffect(() => {
    if (getManagedWhiteboard(tab.id) || entry?.loadError) return;
    if (tab.cloudDocumentId && !cloudHasLoaded && !cloudError) return;
    let cancelled = false;
    void reloadWhiteboardTab(tab.id, { refreshIfMissing: false }).then(() => {
      if (cancelled) return;
      const loaded = getManagedWhiteboard(tab.id);
      if (loaded) {
        setAsyncManaged({ tabId: tab.id, entry: loaded });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [tab.id, tab.cloudDocumentId, cloudHasLoaded, cloudError, loadedFlag, entry?.loadError]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const sessionProbe = managed?.session as unknown as
      | {
          isGestureActive?: () => boolean;
          isEditingText?: () => boolean;
          commitTextEdit?: () => boolean | Promise<boolean | void>;
        }
      | undefined;

    const unregisterHooks = registerWhiteboardEditorHooks(tab.id, {
      getContainer: () => containerRef.current,
      isGestureActive: sessionProbe?.isGestureActive,
      isEditingText: sessionProbe?.isEditingText,
      commitTextEdit: sessionProbe?.commitTextEdit
    });

    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target.closest('[data-testid="whiteboard-canvas-area"]')
      ) {
        setWhiteboardPointerGestureActive(tab.id, true);
      }
    };
    const onPointerEnd = () => {
      setWhiteboardPointerGestureActive(tab.id, false);
    };

    container.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('pointerup', onPointerEnd, true);
    window.addEventListener('pointercancel', onPointerEnd, true);
    window.addEventListener('blur', onPointerEnd);
    return () => {
      container.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('pointerup', onPointerEnd, true);
      window.removeEventListener('pointercancel', onPointerEnd, true);
      window.removeEventListener('blur', onPointerEnd);
      unregisterHooks();
    };
  }, [tab.id, managed]);

  const effectiveMode: EditorMode = entry?.readOnly || entry?.loadError ? 'view' : 'edit';

  useWhiteboardMenuEvents(containerRef, isActive, effectiveMode, managed);

  const handleInteractionActivityChange = useCallback(
    (activity: WhiteboardInteractionActivity) => {
      setWhiteboardInteractionActivity(tab.id, activity);
    },
    [tab.id]
  );

  const moreMenuItems = useMemo<MenuItem[]>(
    () => [
      {
        label: 'Export PNG',
        icon: <Download size={13} />,
        onClick: () => setExportOpen(true)
      }
    ],
    []
  );

  const handleCloseExport = useCallback(() => {
    setExportOpen(false);
    requestAnimationFrame(() => {
      containerRef.current
        ?.querySelector<HTMLElement>('[data-testid="whiteboard-canvas-area"]')
        ?.focus({ preventScroll: true });
    });
  }, []);

  const handleRetrySave = () => {
    void saveWhiteboardForUserAction(tab.id).catch(() => {
      // Save error remains surfaced in `entry.saveError` via store.
    });
  };

  if (entry?.loadError && !managed) {
    return (
      <div
        ref={containerRef}
        data-testid="whiteboard-load-error"
        className="bg-bg-app flex h-full w-full flex-col items-center justify-center gap-3 p-6 text-center"
      >
        <AlertTriangle size={24} className="text-error" />
        <div className="max-w-md space-y-1">
          <p className="text-text-primary m-0 text-sm font-semibold">Could not open whiteboard</p>
          <p className="text-text-secondary m-0 text-xs">{entry.loadError}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => void reloadWhiteboardTab(tab.id)}
          data-testid="whiteboard-retry-load-btn"
        >
          <RefreshCw size={12} />
          Retry
        </Button>
      </div>
    );
  }

  if (!managed) {
    return (
      <div
        ref={containerRef}
        data-testid="whiteboard-loading"
        className="bg-bg-app flex h-full w-full items-center justify-center"
      >
        <LogoLoader size={20} />
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      data-testid="whiteboard-tab"
      data-whiteboard-tab-id={tab.id}
      className="bg-bg-app flex h-full w-full flex-col overflow-hidden"
    >
      <WhiteboardStatusBanners tabId={tab.id} entry={entry} />

      <div className="relative min-h-0 flex-1">
        <WhiteboardWithControls
          session={managed.session}
          mode={effectiveMode}
          allowNavigation
          isActive={isActive}
          fitInitialViewport={!managed.hasStoredViewport && !managed.initialFitApplied}
          onInteractionActivityChange={handleInteractionActivityChange}
          moreMenuItems={moreMenuItems}
          measureEnv={managed.measureEnv}
          className="h-full w-full"
        />

        <WhiteboardStatusChips entry={entry} onRetrySave={handleRetrySave} />
      </div>

      <WhiteboardExportDialog
        isOpen={exportOpen}
        onClose={handleCloseExport}
        title={tab.title}
        scene={managed.session.getScene()}
        elements={managed.session.elements}
        measureEnv={managed.measureEnv}
      />
    </div>
  );
}
