import { useEffect, useEffectEvent, useRef } from 'react';
import type { DashboardWidget } from '@shared/types/query.types';
import { useWidgetSources, type WidgetSourceDef } from '@host/renderer/widgetSources';
import { useDocumentVisible } from './useDocumentVisible';

export interface UseSourceWidgetsOptions {
  /** Absent until the dashboard has loaded. */
  widgets: DashboardWidget[] | undefined;
  isTabActive: boolean;
  run: (widget: DashboardWidget) => void;
}

/**
 * The first run of the widgets that take rows from an extension: when the dashboard is first seen, not when it loads,
 * because a read reaches a server that is not the user's database. An extension that starts or is updated while the
 * dashboard is open gets its widgets run then.
 */
export function useSourceWidgets({ widgets, isTabActive, run }: UseSourceWidgetsOptions): void {
  const sources = useWidgetSources();
  const isShown = useDocumentVisible() && isTabActive && widgets !== undefined;
  const startedRef = useRef(new Map<string, WidgetSourceDef>());

  const start = useEffectEvent(() => {
    for (const source of sources) {
      if (startedRef.current.get(source.id) === source) continue;
      startedRef.current.set(source.id, source);
      widgets?.filter(widget => widget.source?.kind === source.id).forEach(run);
    }
  });

  useEffect(() => {
    if (isShown) start();
  }, [isShown, sources]);

  // The runs of a mount end with it.
  useEffect(() => {
    const started = startedRef.current;
    return () => started.clear();
  }, []);
}
