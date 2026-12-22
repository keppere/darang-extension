// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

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

import { MaxRowsOption } from './MaxRowsOption';

afterEach(cleanup);

const input = () => screen.getByPlaceholderText('10,000 (default)') as HTMLInputElement;

describe('MaxRowsOption', () => {
  it('shows a value that changes from outside, replacing the text being edited', () => {
    const { rerender } = render(<MaxRowsOption maxRows={500} setMaxRows={vi.fn()} />);
    expect(input().value).toBe('500');

    fireEvent.change(input(), { target: { value: '12' } });
    expect(input().value).toBe('12');

    rerender(<MaxRowsOption maxRows={900} setMaxRows={vi.fn()} />);
    expect(input().value).toBe('900');

    rerender(<MaxRowsOption maxRows={undefined} setMaxRows={vi.fn()} />);
    expect(input().value).toBe('');
  });

  it('commits a clamped number on blur, once', () => {
    const setMaxRows = vi.fn();
    render(<MaxRowsOption maxRows={undefined} setMaxRows={setMaxRows} />);

    fireEvent.change(input(), { target: { value: '999999' } });
    fireEvent.blur(input());
    fireEvent.blur(input());

    expect(input().value).toBe('100000');
    expect(setMaxRows).toHaveBeenCalledTimes(1);
    expect(setMaxRows).toHaveBeenCalledWith(100000);
  });
});
