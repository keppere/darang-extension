// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const deepProxy: unknown = new Proxy(() => Promise.resolve({ success: true, data: null }), {
    get: () => deepProxy,
    apply: () => Promise.resolve({ success: true, data: null })
  });
  w.window.electron = deepProxy;
});

import { useState } from 'react';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import type { DashboardWidgetOptions } from '@shared/types/query.types';
import { TimelineOptionsSection } from './TimelineOptionsSection';

afterEach(() => {
  cleanup();
});

function TimelineHarness() {
  const [options, setOptions] = useState<DashboardWidgetOptions>({});
  return (
    <>
      <TimelineOptionsSection
        isOpen={true}
        onToggle={vi.fn()}
        type="statushistory"
        options={options}
        setOptions={setOptions}
      />
      <output data-testid="options">{JSON.stringify(options)}</output>
    </>
  );
}

const storedOptions = () =>
  JSON.parse(screen.getByTestId('options').textContent ?? '{}') as DashboardWidgetOptions;

describe('TimelineOptionsSection percent fields', () => {
  it('lets "50" be typed through "5" and clamps only on blur', () => {
    render(<TimelineHarness />);
    const input = screen.getByLabelText('Row height (%)') as HTMLInputElement;
    expect(input.value).toBe('90');

    fireEvent.change(input, { target: { value: '5' } });
    expect(input.value).toBe('5');
    fireEvent.change(input, { target: { value: '50' } });
    expect(input.value).toBe('50');
    expect(storedOptions().timelineRowHeight).toBe(0.5);

    fireEvent.blur(input);
    expect(input.value).toBe('50');
    expect(storedOptions().timelineRowHeight).toBe(0.5);
  });

  it('clamps a value outside 10 to 100 % when the field loses focus', () => {
    render(<TimelineHarness />);
    const input = screen.getByLabelText('Column width (%)') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.blur(input);
    expect(input.value).toBe('10');
    expect(storedOptions().statusColumnWidth).toBe(0.1);

    fireEvent.change(input, { target: { value: '400' } });
    fireEvent.blur(input);
    expect(input.value).toBe('100');
    expect(storedOptions().statusColumnWidth).toBe(1);
  });

  it('goes back to the default when the field is emptied', () => {
    render(<TimelineHarness />);
    const input = screen.getByLabelText('Row height (%)') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.blur(input);
    expect(input.value).toBe('90');
    expect(storedOptions().timelineRowHeight).toBeUndefined();
  });
});
