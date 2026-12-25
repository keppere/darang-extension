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
import type { DashboardWidgetOptions, ThresholdStep } from '@shared/types/query.types';
import { ThresholdStepsEditor } from './ThresholdStepsEditor';
import { TimelineOptionsSection } from '../customize/TimelineOptionsSection';

afterEach(() => {
  cleanup();
});

/** The editor with its steps held in real state, as the drawer holds them, and shown for the test to read. */
function StepsHarness({ initial }: { initial: ThresholdStep[] }) {
  const [steps, setSteps] = useState(initial);
  return (
    <>
      <ThresholdStepsEditor mode="absolute" setMode={vi.fn()} steps={steps} setSteps={setSteps} />
      <output data-testid="steps">{JSON.stringify(steps.map(s => s.value))}</output>
    </>
  );
}

const storedSteps = () => JSON.parse(screen.getByTestId('steps').textContent ?? '[]') as unknown;

describe('ThresholdStepsEditor typing', () => {
  it('keeps the row being typed in under the cursor and sorts when the field loses focus', () => {
    render(
      <StepsHarness
        initial={[
          { value: null, color: 'green' },
          { value: 80, color: 'red' },
          { value: 90, color: 'orange' }
        ]}
      />
    );
    const first = () => screen.getAllByLabelText('Step value')[0] as HTMLInputElement;
    const input = first();

    fireEvent.change(input, { target: { value: '1' } });
    expect(storedSteps()).toEqual([null, 1, 90]);
    fireEvent.change(first(), { target: { value: '15' } });
    expect(storedSteps()).toEqual([null, 15, 90]);
    fireEvent.change(first(), { target: { value: '150' } });
    expect(storedSteps()).toEqual([null, 150, 90]);
    // Same field, same row: nothing moved while typing.
    expect(first()).toBe(input);
    expect(input.value).toBe('150');

    fireEvent.blur(input);
    expect(storedSteps()).toEqual([null, 90, 150]);
    const values = screen.getAllByLabelText('Step value').map(el => (el as HTMLInputElement).value);
    expect(values).toEqual(['90', '150']);
  });

  it('keeps a half-typed value in the field without storing it', () => {
    render(
      <StepsHarness
        initial={[
          { value: null, color: 'green' },
          { value: 80, color: 'red' }
        ]}
      />
    );
    const input = screen.getByLabelText('Step value') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '' } });
    expect(input.value).toBe('');
    expect(storedSteps()).toEqual([null, 80]);
    fireEvent.blur(input);
    expect(input.value).toBe('80');
  });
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
