// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DashboardWidget } from '@shared/types/query.types';
import { useWidgetRefresh, type UseWidgetRefreshOptions } from './useWidgetRefresh';

function Probe(props: UseWidgetRefreshOptions) {
  useWidgetRefresh(props);
  return null;
}

function makeWidget(id: string, refreshInterval?: string, lastRunAt?: number): DashboardWidget {
  return {
    id,
    title: `Widget ${id}`,
    type: 'table',
    sql: 'SELECT 1',
    refreshInterval,
    lastRunAt,
    x: 0,
    y: 0,
    w: 6,
    h: 3
  };
}

describe('useWidgetRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      writable: true,
      configurable: true
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('a timer fires runIfIdle for the right widget only', async () => {
    const runIfIdle = vi.fn();
    const widgets = [makeWidget('w1', '5s'), makeWidget('w2', 'off')];

    render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} random={() => 0.5} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(1);

    // Advance to 4999ms: not yet fired
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(runIfIdle).not.toHaveBeenCalled();

    // Advance 1ms more (5000ms): fires for w1 only
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(runIfIdle).toHaveBeenCalledTimes(1);
    expect(runIfIdle).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }));
  });

  it('off creates no timer', () => {
    const runIfIdle = vi.fn();
    const widgets = [makeWidget('w1', 'off'), makeWidget('w2', undefined), makeWidget('w3', '')];

    render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(0);
    expect(runIfIdle).not.toHaveBeenCalled();
  });

  it('inactive tab creates no timer and clears existing ones', async () => {
    const runIfIdle = vi.fn();
    const widgets = [makeWidget('w1', '5s')];

    // 1. Inactive on mount creates no timer
    const { rerender } = render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={false} runIfIdle={runIfIdle} />
      </StrictMode>
    );
    expect(vi.getTimerCount()).toBe(0);

    // 2. Tab becomes active -> creates timer
    rerender(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} />
      </StrictMode>
    );
    expect(vi.getTimerCount()).toBe(1);

    // 3. Tab becomes inactive -> clears timer
    rerender(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={false} runIfIdle={runIfIdle} />
      </StrictMode>
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('visibility hidden pauses and clears existing timers', async () => {
    const runIfIdle = vi.fn();
    const widgets = [makeWidget('w1', '5s')];

    render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(1);

    // Override document.visibilityState to 'hidden' and dispatch event
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      writable: true,
      configurable: true
    });
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(vi.getTimerCount()).toBe(0);
  });

  it('resume runs only stale widgets', async () => {
    const runIfIdle = vi.fn();
    const currentTime = 10_000;
    const now = () => currentTime;

    // w1: last run at 4_000, interval 5s -> elapsed 6_000 >= 5_000 (stale)
    // w2: last run at 8_000, interval 5s -> elapsed 2_000 < 5_000 (not stale)
    const widgets = [makeWidget('w1', '5s', 4_000), makeWidget('w2', '5s', 8_000)];

    // Mount while tab is inactive (paused)
    const { rerender } = render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={false} runIfIdle={runIfIdle} now={now} />
      </StrictMode>
    );

    expect(runIfIdle).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    // Resume: tab becomes active
    await act(async () => {
      rerender(
        <StrictMode>
          <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} now={now} />
        </StrictMode>
      );
    });

    // Only w1 was stale and ran
    expect(runIfIdle).toHaveBeenCalledTimes(1);
    expect(runIfIdle).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }));
    // Both timers restarted
    expect(vi.getTimerCount()).toBe(2);
  });

  it('interval change replaces the timer', async () => {
    const runIfIdle = vi.fn();
    const widget5s = makeWidget('w1', '5s');
    const widget10s = makeWidget('w1', '10s');

    const { rerender } = render(
      <StrictMode>
        <Probe widgets={[widget5s]} isTabActive={true} runIfIdle={runIfIdle} random={() => 0.5} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(1);

    // Change interval to 10s
    rerender(
      <StrictMode>
        <Probe widgets={[widget10s]} isTabActive={true} runIfIdle={runIfIdle} random={() => 0.5} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(1);

    // Advance 5000ms: old 5s timer should NOT fire
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(runIfIdle).not.toHaveBeenCalled();

    // Advance another 5000ms (10000ms total): 10s timer fires
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(runIfIdle).toHaveBeenCalledTimes(1);
    expect(runIfIdle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'w1', refreshInterval: '10s' })
    );
  });

  it('a new runIfIdle on re-render keeps the timers and is the one called', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const widgets = [makeWidget('w1', '5s')];

    const { rerender } = render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={first} random={() => 0.5} />
      </StrictMode>
    );
    expect(vi.getTimerCount()).toBe(1);

    rerender(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={second} random={() => 0.5} />
      </StrictMode>
    );
    expect(vi.getTimerCount()).toBe(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('unmount clears every timer (assert vi.getTimerCount() === 0)', () => {
    const runIfIdle = vi.fn();
    const widgets = [makeWidget('w1', '5s'), makeWidget('w2', '10s'), makeWidget('w3', '30s')];

    render(
      <StrictMode>
        <Probe widgets={widgets} isTabActive={true} runIfIdle={runIfIdle} />
      </StrictMode>
    );

    expect(vi.getTimerCount()).toBe(3);

    cleanup();

    expect(vi.getTimerCount()).toBe(0);
  });
  it('adding another widget does not postpone the timers of unchanged widgets', async () => {
    const runIfIdle = vi.fn();
    const first = [makeWidget('w1', '10s')];

    const { rerender } = render(
      <Probe widgets={first} isTabActive={true} runIfIdle={runIfIdle} random={() => 0.5} />
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });

    // A second widget is added at t = 8 s; w1's timer must keep its original phase.
    const second = [...first, makeWidget('w2', '30s')];
    rerender(
      <Probe widgets={second} isTabActive={true} runIfIdle={runIfIdle} random={() => 0.5} />
    );
    expect(vi.getTimerCount()).toBe(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(runIfIdle).toHaveBeenCalledTimes(1);
    expect(runIfIdle).toHaveBeenCalledWith(expect.objectContaining({ id: 'w1' }));
  });
});
