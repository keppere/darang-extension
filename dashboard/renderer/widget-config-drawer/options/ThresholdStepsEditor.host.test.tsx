// @vitest-environment happy-dom
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ThresholdStep } from '@shared/types/query.types';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  const handler: ProxyHandler<object> = {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      return new Proxy(() => Promise.resolve(null), handler);
    }
  };
  w.window.electron = new Proxy({}, handler);
});

import { ThresholdStepsEditor } from './ThresholdStepsEditor';

afterEach(cleanup);

/** Types over the whole field, one change per key, into whatever has the focus. */
function typeOver(text: string) {
  let typed = '';
  for (const key of text) {
    const field = document.activeElement as HTMLInputElement;
    typed = typed === '' ? key : field.value + key;
    fireEvent.change(field, { target: { value: typed } });
  }
}

describe('ThresholdStepsEditor', () => {
  let steps: ThresholdStep[];

  function Editor({ initial }: { initial: ThresholdStep[] }) {
    const [state, setState] = useState(initial);
    steps = state;
    return (
      <>
        <ThresholdStepsEditor mode="absolute" setMode={vi.fn()} steps={state} setSteps={setState} />
        <button type="button">Elsewhere</button>
      </>
    );
  }
  const fields = () => screen.getAllByLabelText<HTMLInputElement>('Step value');
  const shown = () => fields().map(f => f.value);

  const initial: ThresholdStep[] = [
    { value: null, color: '#00ff00' },
    { value: 40, color: '#ffff00' },
    { value: 80, color: '#ff0000' }
  ];

  it('changes only the step that is typed into, even when its value passes another', () => {
    render(<Editor initial={initial} />);
    act(() => fields()[1].focus());
    typeOver('150');
    expect(steps).toEqual([initial[0], initial[1], { value: 150, color: '#ff0000' }]);
  });

  it('keeps the rows in place while editing, and lists them in order afterwards', () => {
    render(<Editor initial={initial} />);
    act(() => fields()[1].focus());
    typeOver('10');
    expect(shown()).toEqual(['40', '10']);
    act(() => screen.getByText('Elsewhere').focus());
    expect(shown()).toEqual(['10', '40']);
  });

  it('colors the step whose swatch was clicked, though its color dialog takes the focus', () => {
    render(<Editor initial={initial} />);
    act(() => fields()[0].focus());
    typeOver('150');
    const swatch = screen.getByLabelText<HTMLInputElement>('Color from 150');
    act(() => swatch.focus());
    act(() => swatch.blur());
    expect(shown()).toEqual(['80', '150']);
    fireEvent.change(swatch, { target: { value: '#0000ff' } });
    expect(steps).toEqual([initial[0], { value: 150, color: '#0000ff' }, initial[2]]);
  });

  it('writes nothing when a field is only looked at', () => {
    const setSteps = vi.fn();
    const unsorted = [initial[2], initial[0], initial[1]];
    render(
      <ThresholdStepsEditor
        mode="absolute"
        setMode={vi.fn()}
        steps={unsorted}
        setSteps={setSteps}
      />
    );
    act(() => fields()[0].focus());
    act(() => fields()[0].blur());
    expect(shown()).toEqual(['40', '80']);
    expect(setSteps).not.toHaveBeenCalled();
  });

  it('removes the step whose bin was clicked, though leaving the field sorts the list', () => {
    render(<Editor initial={initial} />);
    act(() => fields()[1].focus());
    typeOver('10');
    const bin = screen.getAllByLabelText('Remove step')[1];
    act(() => bin.focus());
    fireEvent.click(bin);
    expect(steps.map(s => s.value)).toEqual([null, 40]);
  });

  it('can be cleared while typing, and shows the kept value when left empty', () => {
    render(<Editor initial={initial} />);
    const field = fields()[0];
    act(() => field.focus());
    fireEvent.change(field, { target: { value: '' } });
    expect(field.value).toBe('');
    act(() => screen.getByText('Elsewhere').focus());
    expect(shown()).toEqual(['40', '80']);
  });

  it('edits and removes the step shown in the row when the stored steps are out of order', () => {
    render(<Editor initial={[initial[2], initial[0], initial[1]]} />);
    act(() => fields()[0].focus());
    typeOver('50');
    expect(steps.map(s => s.value)).toEqual([80, null, 50]);
    fireEvent.click(screen.getAllByLabelText('Remove step')[1]);
    expect(steps.map(s => s.value)).toEqual([null, 50]);
  });
});
