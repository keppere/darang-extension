// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

import { render, screen, cleanup } from '@testing-library/react';
import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { StatCardRenderer } from './StatCardRenderer';

afterEach(cleanup);

const rows = [{ v: 10 }, { v: null }, { v: '30' }, { v: null }];

function show(statCalc?: DashboardWidgetOptions['statCalc']) {
  render(<StatCardRenderer rows={rows} fields={[{ name: 'v' }]} options={{ statCalc }} />);
}

describe('StatCardRenderer', () => {
  it.each([
    [undefined, '30'],
    ['first', '10'],
    ['min', '10'],
    ['mean', '20'],
    ['sum', '40'],
    ['count', '4']
  ] as const)('reads %s without taking empty cells for zeros', (calc, shown) => {
    show(calc);
    expect(screen.getByText(shown)).toBeTruthy();
  });
});
