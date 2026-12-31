// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const w = globalThis as unknown as { window?: Record<string, unknown> };
  w.window = w.window ?? {};
  w.window.electron = new Proxy({}, { get: () => new Proxy({}, { get: () => vi.fn() }) });
});

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DecimalsInput } from './DecimalsInput';

describe('DecimalsInput', () => {
  afterEach(cleanup);

  it('is empty and says Automatic while no decimals are set', () => {
    render(<DecimalsInput label="Decimals" decimals={undefined} setDecimals={vi.fn()} />);
    expect((screen.getByPlaceholderText('Automatic') as HTMLInputElement).value).toBe('');
  });

  it('reports a typed number within its limits, and nothing once it is emptied', () => {
    const setDecimals = vi.fn();
    render(<DecimalsInput label="Decimals" decimals={2} setDecimals={setDecimals} />);
    const input = screen.getByPlaceholderText('Automatic');
    for (const value of ['0', '40', '']) fireEvent.change(input, { target: { value } });
    expect(setDecimals.mock.calls).toEqual([[0], [10], [undefined]]);
  });
});
