import { createElement, lazy, useEffect } from 'react';
import { ListChecks } from 'lucide-react';
import { onExtensionEvent } from '@host/renderer/ipc';
import type { RendererContext } from '@host/renderer/lifecycle';
import { log as rootLog } from '@host/renderer/log';
import { readTabPayload } from '@host/renderer/tabs';
import { bestEffort } from '@shared/utils/async';
import { dropRun, followRun, isRunning } from './runs.store';
import { RUN_TAB } from './runTabs';
import { collectionSectionKey } from '../sidebar/collectionSection';

const log = rootLog.child('http-runs');

const LazyRunTab = lazy(() => import('./RunTab').then(({ RunTab }) => ({ default: RunTab })));

/** Follows the runs, also those of a tab that is hidden. */
function RunSync() {
  useEffect(
    () =>
      onExtensionEvent('http:run-changed', ({ runId }) => {
        void bestEffort(followRun(runId), 'read a report', log);
      }),
    []
  );
  return null;
}

/** The tab a folder or a collection is run in. */
export function registerRuns(ctx: RendererContext): void {
  ctx.tabKinds.register({
    id: RUN_TAB,
    title: 'Run',
    component: LazyRunTab,
    icon: () => createElement(ListChecks, { size: 14 }),
    // What was chosen for the next run is in the view.
    pinned: true,
    // Its report is not saved, so there would be nothing to show after a restart.
    persisted: false,
    sectionKey: ({ collectionId }) => collectionSectionKey(collectionId),
    onClosed: dropRun,
    unsavedEdits: {
      count(tabId) {
        const payload = readTabPayload(tabId, RUN_TAB);
        return payload && isRunning(payload) ? 1 : 0;
      },
      describe: count =>
        count === 1 ? 'a run that is still going on' : `${count} runs that are still going on`
    }
  });
  ctx.appEffects.register(RunSync);
}
