import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { DashboardWidget } from '@shared/types/query.types';
import { parseRefreshIntervalMs, withJitter, isStale } from './refreshSchedule';

export interface UseWidgetRefreshOptions {
  widgets: DashboardWidget[];
  isTabActive: boolean;
  runIfIdle: (widget: DashboardWidget) => void | Promise<unknown>;
  now?: () => number;
  random?: () => number;
}

export function useWidgetRefresh({
  widgets,
  isTabActive,
  runIfIdle,
  now = Date.now,
  random = Math.random
}: UseWidgetRefreshOptions): void {
  const readWidgets = useEffectEvent(() => widgets);
  const runWidgetIfIdle = useEffectEvent((widget: DashboardWidget) => runIfIdle(widget));
  const readNow = useEffectEvent(() => now());
  const readRandom = useEffectEvent(() => random());

  const timersRef = useRef<Map<string, { timerId: ReturnType<typeof setInterval>; ms: number }>>(
    new Map()
  );

  const [isDocVisible, setIsDocVisible] = useState(() =>
    typeof document !== 'undefined' ? document.visibilityState !== 'hidden' : true
  );

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const handleVisibilityChange = () => {
      setIsDocVisible(document.visibilityState !== 'hidden');
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  const isEnabled = isTabActive && isDocVisible;

  const wasPausedRef = useRef(
    !isTabActive || (typeof document !== 'undefined' && document.visibilityState === 'hidden')
  );

  // Derive schedule key from widget ids and intervals so other widget property changes don't reset timers
  const scheduleKey = widgets.map(w => `${w.id}:${w.refreshInterval || 'off'}`).join('|');

  // Pause/resume and teardown: leaving the enabled state (or unmounting) stops every timer.
  useEffect(() => {
    const timers = timersRef.current;

    if (!isEnabled) {
      wasPausedRef.current = true;
      return;
    }

    // On resume: run stale widgets once immediately
    if (wasPausedRef.current) {
      wasPausedRef.current = false;
      for (const widget of readWidgets()) {
        const ms = parseRefreshIntervalMs(widget.refreshInterval);
        if (ms !== null && isStale(widget.lastRunAt, ms, readNow())) {
          runWidgetIfIdle(widget);
        }
      }
    }

    return () => {
      for (const timer of timers.values()) {
        clearInterval(timer.timerId);
      }
      timers.clear();
    };
  }, [isEnabled]);

  // Reconcile timers with the widgets. Only added, removed or re-timed widgets are touched, so
  // editing one widget does not postpone every other widget's next refresh.
  useEffect(() => {
    if (!isEnabled) return;
    const timers = timersRef.current;

    const targetMap = new Map<string, number>();
    for (const widget of readWidgets()) {
      const ms = parseRefreshIntervalMs(widget.refreshInterval);
      if (ms !== null) {
        targetMap.set(widget.id, ms);
      }
    }

    for (const [id, timer] of timers.entries()) {
      if (targetMap.get(id) !== timer.ms) {
        clearInterval(timer.timerId);
        timers.delete(id);
      }
    }

    for (const [id, ms] of targetMap.entries()) {
      if (!timers.has(id)) {
        const period = withJitter(ms, () => readRandom());
        const timerId = setInterval(() => {
          const latest = readWidgets().find(w => w.id === id);
          if (latest) {
            // Auto-refresh with an absolute range re-runs the same fixed window.
            runWidgetIfIdle(latest);
          }
        }, period);
        timers.set(id, { timerId, ms });
      }
    }
  }, [isEnabled, scheduleKey]);
}
