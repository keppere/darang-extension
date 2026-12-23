import { useEffect, useRef, type RefObject } from 'react';
import type * as EChartsModule from 'echarts';
import type { ECharts } from 'echarts';
import { resolveThemeColors } from '@host/renderer/themeColors';
import { log as rootLog } from '@host/renderer/log';
import type { KubeChartProps } from './types';

const log = rootLog.child('kube-chart');

// ECharts is the host's (an async host module), loaded once on the first chart: the package never bundles it.
let echartsLoad: Promise<typeof EChartsModule> | undefined;
function loadECharts(): Promise<typeof EChartsModule> {
  // A failed load is forgotten, so the next chart tries again.
  echartsLoad ??= import('echarts').catch((err: unknown) => {
    echartsLoad = undefined;
    throw err;
  });
  return echartsLoad;
}

/** Draws the chart on `node` and follows its size and the theme; returns what stops it. */
function drawChart(
  echarts: typeof EChartsModule,
  node: HTMLDivElement,
  optionRef: RefObject<KubeChartProps['option']>,
  chartInstanceRef: RefObject<ECharts | null>
): () => void {
  // An instance left on the node makes ECharts warn and not redraw.
  echarts.getInstanceByDom(node)?.dispose();
  const chart = echarts.init(node);
  chartInstanceRef.current = chart;

  const resolved = resolveThemeColors(optionRef.current, node);
  chart.setOption(resolved, { notMerge: true });

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      chart.resize();
    });
    resizeObserver.observe(node);
  }

  let themeObserver: MutationObserver | null = null;
  if (
    typeof MutationObserver !== 'undefined' &&
    typeof document !== 'undefined' &&
    document.documentElement
  ) {
    themeObserver = new MutationObserver(() => {
      const updated = resolveThemeColors(optionRef.current, node);
      chart.setOption(updated, { notMerge: true });
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'class']
    });
  }

  return () => {
    resizeObserver?.disconnect();
    themeObserver?.disconnect();
    chart.dispose();
    chartInstanceRef.current = null;
  };
}

export function KubeChart({ option, height = 200, className }: KubeChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartInstanceRef = useRef<ECharts | null>(null);
  const optionRef = useRef(option);
  useEffect(() => {
    optionRef.current = option;
  }, [option]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    let cancelled = false;
    let stop: (() => void) | undefined;
    loadECharts().then(
      echarts => {
        // A chart unmounted before ECharts arrived (React 19 StrictMode mounts twice) draws nothing.
        if (cancelled) return;
        stop = drawChart(echarts, node, optionRef, chartInstanceRef);
      },
      (err: unknown) => log.error('could not load the chart library', err)
    );
    return () => {
      cancelled = true;
      stop?.();
    };
  }, []);

  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    const chart = chartInstanceRef.current;
    const node = containerRef.current;
    if (!chart || !node) return;

    const resolved = resolveThemeColors(option, node);
    chart.setOption(resolved, { notMerge: true });
  }, [option]);

  return (
    <div
      ref={containerRef}
      className={className}
      style={{
        width: '100%',
        height: typeof height === 'number' ? `${height}px` : height
      }}
    />
  );
}
