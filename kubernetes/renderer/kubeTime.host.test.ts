// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { formatKubeTime, kubeTimeTitle, useKubeZone } from './kubeTime';
import { formatConditionsTable } from './overview/storageAccessCluster.helpers';
import { overviewFor } from './overview/index';
import type { OverviewContext } from './overview/types';

// Core stores and bridges this test reads or stubs, loaded at run time as the SSH tests do (the code under test reaches them only through @host/*).
const { useGridDisplayStore } = await import('@renderer/store/gridDisplay.store');

describe('formatKubeTime', () => {
  it('formats RFC 3339 string with Z offset into target zones without fractions', () => {
    const iso = '2026-10-31T14:25:17Z';
    expect(formatKubeTime(iso, 'UTC')).toBe('2026-10-31 14:25:17');
    expect(formatKubeTime(iso, 'Asia/Ho_Chi_Minh')).toBe('2026-10-31 21:25:17');
  });

  it('formats RFC 3339 string with explicit timezone offset into target zone', () => {
    const withOffset = '2026-10-31T21:25:17+07:00';
    expect(formatKubeTime(withOffset, 'UTC')).toBe('2026-10-31 14:25:17');
    expect(formatKubeTime(withOffset, 'Asia/Ho_Chi_Minh')).toBe('2026-10-31 21:25:17');
  });

  it('drops fractional seconds', () => {
    const withFractions = '2026-10-31T14:25:17.123456Z';
    expect(formatKubeTime(withFractions, 'UTC')).toBe('2026-10-31 14:25:17');
    expect(formatKubeTime(withFractions, 'Asia/Ho_Chi_Minh')).toBe('2026-10-31 21:25:17');
  });

  it('returns text without offset unchanged', () => {
    expect(formatKubeTime('2026-10-31 14:25:17', 'UTC')).toBe('2026-10-31 14:25:17');
    expect(formatKubeTime('random-string', 'UTC')).toBe('random-string');
  });

  it('handles non-string values by returning string representation', () => {
    expect(formatKubeTime(12345, 'UTC')).toBe('12345');
    expect(formatKubeTime(true, 'UTC')).toBe('true');
  });

  it('returns empty string for null and undefined', () => {
    expect(formatKubeTime(null, 'UTC')).toBe('');
    expect(formatKubeTime(undefined, 'UTC')).toBe('');
  });

  it('handles invalid date string with offset by returning as text', () => {
    expect(formatKubeTime('not-a-dateZ', 'UTC')).toBe('not-a-dateZ');
    expect(formatKubeTime('2026-99-99T99:99:99Z', 'UTC')).toBe('2026-99-99T99:99:99Z');
  });
});

describe('kubeTimeTitle', () => {
  it('creates tooltip with original text, resolved zone, and offset label', () => {
    const iso = '2026-10-31T14:25:17Z';
    expect(kubeTimeTitle(iso, 'Asia/Ho_Chi_Minh')).toBe(
      '2026-10-31T14:25:17Z · shown in Asia/Ho_Chi_Minh (UTC+07:00)'
    );
    expect(kubeTimeTitle(iso, 'UTC')).toBe('2026-10-31T14:25:17Z · shown in UTC (UTC+00:00)');
  });

  it('returns unoffset strings or empty values as-is', () => {
    expect(kubeTimeTitle('plain-text', 'UTC')).toBe('plain-text');
    expect(kubeTimeTitle('', 'UTC')).toBe('');
  });
});

describe('useKubeZone hook', () => {
  it('re-renders when gridDisplayStore temporalZone changes', () => {
    const initialPrefs = useGridDisplayStore.getState().prefs;
    const { result } = renderHook(() => useKubeZone());

    act(() => {
      useGridDisplayStore.setState({ prefs: { ...initialPrefs, zone: 'Asia/Ho_Chi_Minh' } });
    });
    expect(result.current).toBe('Asia/Ho_Chi_Minh');

    act(() => {
      useGridDisplayStore.setState({ prefs: { ...initialPrefs, zone: 'UTC' } });
    });
    expect(result.current).toBe('UTC');

    act(() => {
      useGridDisplayStore.setState({ prefs: { ...initialPrefs, zone: 'America/Los_Angeles' } });
    });
    expect(result.current).toBe('America/Los_Angeles');

    // Restore initial prefs
    act(() => {
      useGridDisplayStore.setState({ prefs: initialPrefs });
    });
  });
});

describe('zone switching across DST dates in overview Created and Conditions table', () => {
  const summerIso = '2026-10-31T12:00:00Z'; // PDT (UTC-7)
  const winterIso = '2026-11-02T12:00:00Z'; // PST (UTC-8)

  it('switches overview "Created" value across Asia/Ho_Chi_Minh, UTC, and America/Los_Angeles with DST', () => {
    const deploySpec = overviewFor('apps', 'Deployment')!;
    const makeDeploy = (ts: string) => ({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name: 'test-deploy', namespace: 'default', creationTimestamp: ts },
      spec: { replicas: 1 },
      status: { replicas: 1, readyReplicas: 1, updatedReplicas: 1, availableReplicas: 1 }
    });

    // Summer date (Oct 31, 2026 - PDT is UTC-7)
    const ctxUTC: OverviewContext = { now: 0, zone: 'UTC' };
    const ctxHCM: OverviewContext = { now: 0, zone: 'Asia/Ho_Chi_Minh' };
    const ctxLA: OverviewContext = { now: 0, zone: 'America/Los_Angeles' };

    const summerDeploy = makeDeploy(summerIso);
    const summerRowUTC = deploySpec
      .summarize(summerDeploy, ctxUTC)[0]
      .rows.find(r => r.label === 'Created');
    const summerRowHCM = deploySpec
      .summarize(summerDeploy, ctxHCM)[0]
      .rows.find(r => r.label === 'Created');
    const summerRowLA = deploySpec
      .summarize(summerDeploy, ctxLA)[0]
      .rows.find(r => r.label === 'Created');

    expect(summerRowUTC?.value).toBe('2026-10-31 12:00:00');
    expect(summerRowHCM?.value).toBe('2026-10-31 19:00:00');
    expect(summerRowLA?.value).toBe('2026-10-31 05:00:00');

    // Winter date (Nov 2, 2026 - PST is UTC-8)
    const winterDeploy = makeDeploy(winterIso);
    const winterRowUTC = deploySpec
      .summarize(winterDeploy, ctxUTC)[0]
      .rows.find(r => r.label === 'Created');
    const winterRowHCM = deploySpec
      .summarize(winterDeploy, ctxHCM)[0]
      .rows.find(r => r.label === 'Created');
    const winterRowLA = deploySpec
      .summarize(winterDeploy, ctxLA)[0]
      .rows.find(r => r.label === 'Created');

    expect(winterRowUTC?.value).toBe('2026-11-02 12:00:00');
    expect(winterRowHCM?.value).toBe('2026-11-02 19:00:00');
    expect(winterRowLA?.value).toBe('2026-11-02 04:00:00');
  });

  it('switches Conditions table timestamp across Asia/Ho_Chi_Minh, UTC, and America/Los_Angeles with DST', () => {
    const makeConditions = (ts: string) => [
      {
        type: 'Ready',
        status: 'True',
        reason: 'Ready',
        message: 'Object is ready',
        lastTransitionTime: ts
      }
    ];

    // Summer date (PDT is UTC-7)
    const summerTableUTC = formatConditionsTable(
      makeConditions(summerIso),
      'lastTransitionTime',
      'UTC'
    );
    const summerTableHCM = formatConditionsTable(
      makeConditions(summerIso),
      'lastTransitionTime',
      'Asia/Ho_Chi_Minh'
    );
    const summerTableLA = formatConditionsTable(
      makeConditions(summerIso),
      'lastTransitionTime',
      'America/Los_Angeles'
    );

    expect(summerTableUTC?.lines[0][4]).toBe('2026-10-31 12:00:00');
    expect(summerTableHCM?.lines[0][4]).toBe('2026-10-31 19:00:00');
    expect(summerTableLA?.lines[0][4]).toBe('2026-10-31 05:00:00');

    // Winter date (PST is UTC-8)
    const winterTableUTC = formatConditionsTable(
      makeConditions(winterIso),
      'lastTransitionTime',
      'UTC'
    );
    const winterTableHCM = formatConditionsTable(
      makeConditions(winterIso),
      'lastTransitionTime',
      'Asia/Ho_Chi_Minh'
    );
    const winterTableLA = formatConditionsTable(
      makeConditions(winterIso),
      'lastTransitionTime',
      'America/Los_Angeles'
    );

    expect(winterTableUTC?.lines[0][4]).toBe('2026-11-02 12:00:00');
    expect(winterTableHCM?.lines[0][4]).toBe('2026-11-02 19:00:00');
    expect(winterTableLA?.lines[0][4]).toBe('2026-11-02 04:00:00');
  });
});
