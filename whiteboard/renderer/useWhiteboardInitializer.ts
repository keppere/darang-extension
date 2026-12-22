import { useEffect, useRef, useState } from 'react';
import {
  useAuthLoading,
  useCloudDocuments,
  useCloudSyncStatus,
  useHostTabs
} from '@host/renderer/cloudDocuments';
import { useWhiteboardStore } from '@ext/whiteboard/renderer/whiteboard.store';
import { log as rootLog } from '@host/renderer/log';
import type * as WhiteboardRuntime from './whiteboardRuntime';
import type { ReloadWhiteboardTabOptions, SeenCloudRevision } from './whiteboardRuntime';

type WhiteboardRuntimeModule = typeof WhiteboardRuntime;

const log = rootLog.child('whiteboard-init');

/**
 * Reloads a whiteboard tab cleanly from the cloud store without pulling the whiteboard runtime into
 * eager entry bundles (`WhiteboardTab` calls this only once a whiteboard tab exists).
 */
export async function reloadWhiteboardTab(
  tabId: string,
  options?: ReloadWhiteboardTabOptions
): Promise<void> {
  const { reloadWhiteboardTab: reload } = await import('./whiteboardRuntime');
  return reload(tabId, options);
}

/**
 * Initializes open whiteboard tabs lazily (only loads the whiteboard sync/autosave/registry runtime
 * once at least one whiteboard tab exists) and reconciles remote updates, conflicts and deletions.
 */
export function useWhiteboardInitializer(authInitialized: boolean): void {
  const loadingAuth = useAuthLoading();
  const tabs = useHostTabs();
  const cloudDocs = useCloudDocuments();
  const { hasLoaded: cloudHasLoaded, error: cloudError } = useCloudSyncStatus();
  const entries = useWhiteboardStore(s => s.entries);

  const inFlightRef = useRef<Set<string>>(new Set());
  const seenRevisionsRef = useRef<Map<string, SeenCloudRevision>>(new Map());
  const deferredTabsRef = useRef<Set<string>>(new Set());
  const unmountedRef = useRef(false);
  const [interactionTick, setInteractionTick] = useState(0);
  const [runtime, setRuntime] = useState<WhiteboardRuntimeModule | null>(null);

  const hasWhiteboardTabs = tabs.some(t => t.extension?.kind === 'whiteboard');

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!hasWhiteboardTabs || runtime) return;
    let cancelled = false;
    void import('./whiteboardRuntime')
      .then(mod => {
        if (!cancelled) setRuntime(() => mod);
      })
      .catch(err => {
        log.error('Failed to load whiteboard runtime', err);
      });
    return () => {
      cancelled = true;
    };
  }, [hasWhiteboardTabs, runtime]);

  useEffect(() => {
    if (!hasWhiteboardTabs) return;
    const wake = () => {
      if (deferredTabsRef.current.size === 0) return;
      setInteractionTick(t => t + 1);
    };
    window.addEventListener('whiteboard:interaction-ended', wake);
    window.addEventListener('focusout', wake);
    return () => {
      window.removeEventListener('whiteboard:interaction-ended', wake);
      window.removeEventListener('focusout', wake);
    };
  }, [hasWhiteboardTabs]);

  useEffect(() => {
    if (!runtime || !authInitialized || loadingAuth || !hasWhiteboardTabs) return;

    let cancelled = false;
    void runtime.reconcileAllWhiteboards({
      seenRevisions: seenRevisionsRef.current,
      inFlight: inFlightRef.current,
      deferredTabs: deferredTabsRef.current,
      isCancelled: () => cancelled,
      isUnmounted: () => unmountedRef.current
    });

    return () => {
      cancelled = true;
    };
  }, [
    runtime,
    tabs,
    cloudDocs,
    cloudHasLoaded,
    cloudError,
    entries,
    authInitialized,
    loadingAuth,
    hasWhiteboardTabs,
    interactionTick
  ]);
}
