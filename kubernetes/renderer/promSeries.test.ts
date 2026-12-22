import { describe, expect, it } from 'vitest';
import type { KubePromRangeResult } from '@ext/kubernetes/shared/types';
import {
  clampCategory,
  hasData,
  latestOf,
  promChart,
  promStacked,
  visibleCategories
} from './promSeries';

describe('promSeries', () => {
  describe('latestOf', () => {
    it('returns the last non-null finite value', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000, 2000, 3000, 4000],
        series: {
          'cpu.usage': [0.1, null, 0.45, null]
        },
        readAt: 4000
      };
      expect(latestOf(res, 'cpu.usage')).toBe(0.45);
    });

    it('returns null when absent or all values are null', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000, 2000],
        series: {
          'cpu.usage': [null, null]
        },
        readAt: 2000
      };
      expect(latestOf(res, 'cpu.usage')).toBeNull();
      expect(latestOf(res, 'cpu.limits')).toBeNull();
      expect(latestOf(null, 'cpu.usage')).toBeNull();
    });
  });

  describe('hasData', () => {
    it('returns true when series has at least one non-null value in the category', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000, 2000],
        series: {
          'cpu.usage': [null, 0.2]
        },
        readAt: 2000
      };
      expect(hasData(res, 'cpu')).toBe(true);
      expect(hasData(res, 'memory')).toBe(false);
      expect(hasData(res, 'network')).toBe(false);
      expect(hasData(res, 'filesystem')).toBe(false);
    });

    it('returns true when perPod has readings for cpu or memory', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000],
        series: {},
        perPod: {
          cpu: {
            'pod-1': [0.15]
          }
        },
        readAt: 1000
      };
      expect(hasData(res, 'cpu')).toBe(true);
      expect(hasData(res, 'memory')).toBe(false);
    });

    it('returns false for null, empty or all-null results', () => {
      expect(hasData(null, 'cpu')).toBe(false);
      const res: KubePromRangeResult = {
        available: true,
        times: [],
        series: {
          'cpu.usage': [null, null]
        },
        readAt: 1000
      };
      expect(hasData(res, 'cpu')).toBe(false);
    });
  });

  describe('visibleCategories and clampCategory', () => {
    it('visibleCategories returns all 4 for prometheus, removing hidden ones except CPU', () => {
      expect(visibleCategories({ hiddenCategories: [] }, 'prometheus')).toEqual([
        'cpu',
        'memory',
        'network',
        'filesystem'
      ]);

      // CPU is always visible even if included in hiddenCategories
      expect(visibleCategories({ hiddenCategories: ['cpu', 'network'] }, 'prometheus')).toEqual([
        'cpu',
        'memory',
        'filesystem'
      ]);
    });

    it('visibleCategories returns cpu and memory only for metrics-server', () => {
      expect(visibleCategories({ hiddenCategories: [] }, 'metrics-server')).toEqual([
        'cpu',
        'memory'
      ]);

      expect(visibleCategories({ hiddenCategories: ['memory'] }, 'metrics-server')).toEqual([
        'cpu'
      ]);
    });

    it('visibleCategories returns empty array for none', () => {
      expect(visibleCategories({ hiddenCategories: [] }, 'none')).toEqual([]);
    });

    it('clampCategory returns current category if visible, else falls back to cpu', () => {
      // Switching to metrics-server while on network clamps to cpu
      expect(clampCategory('network', { hiddenCategories: [] }, 'metrics-server')).toBe('cpu');
      expect(clampCategory('filesystem', { hiddenCategories: [] }, 'metrics-server')).toBe('cpu');

      // If category is visible, keeps it
      expect(clampCategory('memory', { hiddenCategories: [] }, 'metrics-server')).toBe('memory');
      expect(clampCategory('network', { hiddenCategories: [] }, 'prometheus')).toBe('network');

      // Hidden category clamped to cpu
      expect(clampCategory('memory', { hiddenCategories: ['memory'] }, 'prometheus')).toBe('cpu');
      expect(clampCategory('network', { hiddenCategories: [] }, 'none')).toBe('cpu');
    });
  });

  describe('promChart', () => {
    describe('category: cpu', () => {
      it('scales to millicores (unit m, precision 0, *1000) when every value is under 1', () => {
        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000, 3000],
          series: {
            'cpu.usage': [0.05, null, 0.45],
            'cpu.requests': [0.5, 0.5, 0.5],
            'cpu.limits': [0.8, 0.8, 0.8]
          },
          readAt: 3000
        };

        const chart = promChart(res, 'cpu');
        expect(chart.unit).toBe('m');
        expect(chart.precision).toBe(0);
        expect(chart.times).toEqual([1000, 2000, 3000]);
        expect(chart.series).toEqual([
          {
            name: 'Usage',
            color: '--color-accent',
            values: [50, null, 450] // Gaps (null) stay null
          }
        ]);
        expect(chart.markLines).toEqual([
          { name: 'Requests', value: 500 },
          { name: 'Limits', value: 800 }
        ]);
      });

      it('keeps unit cores (precision 2) when any value is >= 1', () => {
        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000],
          series: {
            'cpu.usage': [0.5, 1.2],
            'cpu.requests': [1.0, 1.0],
            'cpu.limits': [2.0, 2.0]
          },
          readAt: 2000
        };

        const chart = promChart(res, 'cpu');
        expect(chart.unit).toBe('cores');
        expect(chart.precision).toBe(2);
        expect(chart.series[0].values).toEqual([0.5, 1.2]);
        expect(chart.markLines).toEqual([
          { name: 'Requests', value: 1.0 },
          { name: 'Limits', value: 2.0 }
        ]);
      });

      it('includes cpu.allocatable for a node (or options.allocatable) and skips absent marklines', () => {
        const res: KubePromRangeResult = {
          available: true,
          times: [1000],
          series: {
            'cpu.usage': [0.1],
            'cpu.allocatable': [4.0]
          },
          readAt: 1000
        };

        const chart = promChart(res, 'cpu');
        expect(chart.unit).toBe('cores');
        expect(chart.markLines).toEqual([{ name: 'Allocatable', value: 4.0 }]);

        // With options.allocatable when series is absent
        const chart2 = promChart(
          {
            available: true,
            times: [1000],
            series: { 'cpu.usage': [0.1] },
            readAt: 1000
          },
          'cpu',
          { allocatable: 8.0 }
        );
        expect(chart2.markLines).toEqual([{ name: 'Allocatable', value: 8.0 }]);
      });

      it('handles empty / null result cleanly', () => {
        const chart = promChart(null, 'cpu');
        expect(chart.times).toEqual([]);
        expect(chart.series).toEqual([]);
        expect(chart.markLines).toEqual([]);
        expect(chart.unit).toBe('cores');
        expect(chart.precision).toBe(2);
      });
    });

    describe('category: memory', () => {
      it('converts bytes to MiB when peak < 1024 MiB', () => {
        const mib100 = 100 * 1024 * 1024;
        const mib200 = 200 * 1024 * 1024;
        const mib500 = 500 * 1024 * 1024;

        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000],
          series: {
            'memory.usage': [mib100, mib200],
            'memory.requests': [mib200, mib200],
            'memory.limits': [mib500, mib500]
          },
          readAt: 2000
        };

        const chart = promChart(res, 'memory');
        expect(chart.unit).toBe('MiB');
        expect(chart.precision).toBe(2);
        expect(chart.series[0].values).toEqual([100, 200]);
        expect(chart.markLines).toEqual([
          { name: 'Requests', value: 200 },
          { name: 'Limits', value: 500 }
        ]);
      });

      it('converts bytes to GiB when peak >= 1024 MiB', () => {
        const gib1 = 1 * 1024 * 1024 * 1024;
        const gib2 = 2 * 1024 * 1024 * 1024;
        const gib4 = 4 * 1024 * 1024 * 1024;

        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000],
          series: {
            'memory.usage': [gib1, gib2],
            'memory.limits': [gib4, gib4]
          },
          readAt: 2000
        };

        const chart = promChart(res, 'memory');
        expect(chart.unit).toBe('GiB');
        expect(chart.precision).toBe(2);
        expect(chart.series[0].values).toEqual([1, 2]);
        expect(chart.markLines).toEqual([{ name: 'Limits', value: 4 }]);
      });

      it('handles empty memory result', () => {
        const chart = promChart(null, 'memory');
        expect(chart.unit).toBe('MiB');
        expect(chart.series).toEqual([]);
      });
    });

    describe('category: network', () => {
      it('outputs Receive and Transmit series in KiB/s when peak < 1 MiB/s', () => {
        const kib50 = 50 * 1024;
        const kib100 = 100 * 1024;

        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000],
          series: {
            'network.rx': [kib50, null],
            'network.tx': [null, kib100]
          },
          readAt: 2000
        };

        const chart = promChart(res, 'network');
        expect(chart.unit).toBe('KiB/s');
        expect(chart.precision).toBe(2);
        expect(chart.series).toEqual([
          { name: 'Receive', color: '--color-accent', values: [50, null] },
          { name: 'Transmit', color: '--color-success', values: [null, 100] }
        ]);
        expect(chart.markLines).toEqual([]);
      });

      it('outputs in MiB/s when peak >= 1 MiB/s', () => {
        const mib2 = 2 * 1024 * 1024;
        const mib5 = 5 * 1024 * 1024;

        const res: KubePromRangeResult = {
          available: true,
          times: [1000, 2000],
          series: {
            'network.rx': [mib2, mib5]
          },
          readAt: 2000
        };

        const chart = promChart(res, 'network');
        expect(chart.unit).toBe('MiB/s');
        expect(chart.series[0].values).toEqual([2, 5]);
      });
    });

    describe('category: filesystem', () => {
      it('outputs usage series and a filesystem.limit mark line', () => {
        const mib100 = 100 * 1024 * 1024;
        const mib500 = 500 * 1024 * 1024;

        const res: KubePromRangeResult = {
          available: true,
          times: [1000],
          series: {
            'filesystem.usage': [mib100],
            'filesystem.limit': [mib500]
          },
          readAt: 1000
        };

        const chart = promChart(res, 'filesystem');
        expect(chart.unit).toBe('MiB');
        expect(chart.series[0].values).toEqual([100]);
        expect(chart.markLines).toEqual([{ name: 'Limit', value: 500 }]);
      });
    });
  });

  describe('promStacked', () => {
    it('returns times and per-pod series for cpu', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000, 2000],
        series: {},
        perPod: {
          cpu: {
            'web-1': [0.05, 0.1],
            'web-2': [0.2, null],
            others: [0.01, 0.02]
          }
        },
        readAt: 2000
      };

      const stacked = promStacked(res, 'cpu');
      expect(stacked.unit).toBe('m');
      expect(stacked.precision).toBe(0);
      expect(stacked.times).toEqual([1000, 2000]);
      expect(stacked.series).toEqual([
        { name: 'web-1', values: [50, 100] },
        { name: 'web-2', values: [200, null] },
        { name: 'others', values: [10, 20] }
      ]);
    });

    it('returns per-pod series for memory in MiB or GiB', () => {
      const gib2 = 2 * 1024 * 1024 * 1024;
      const res: KubePromRangeResult = {
        available: true,
        times: [1000],
        series: {},
        perPod: {
          memory: {
            'db-1': [gib2]
          }
        },
        readAt: 1000
      };

      const stacked = promStacked(res, 'memory');
      expect(stacked.unit).toBe('GiB');
      expect(stacked.precision).toBe(2);
      expect(stacked.series).toEqual([{ name: 'db-1', values: [2] }]);
    });

    it('returns empty series when perPod is absent', () => {
      const res: KubePromRangeResult = {
        available: true,
        times: [1000],
        series: {},
        readAt: 1000
      };
      const stacked = promStacked(res, 'cpu');
      expect(stacked.series).toEqual([]);
      expect(stacked.times).toEqual([1000]);
    });
  });
});
