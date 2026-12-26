// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { readBody } = vi.hoisted(() => ({ readBody: vi.fn() }));
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi: { readBody } }));

import type { IndexedPage } from './bodyIndex';
import { useBodyPages } from './useBodyPages';

const page = (start: number): IndexedPage => ({
  start,
  end: start + 1,
  rows: 1,
  lines: 1,
  isContinued: false,
  firstRow: start,
  linesBefore: start
});
const show = (...starts: number[]) =>
  renderHook(({ shown }) => useBodyPages('b', shown), {
    initialProps: { shown: starts.map(page) },
    wrapper: StrictMode
  });

beforeEach(() => readBody.mockReset().mockResolvedValue({ text: 'x' }));
afterEach(cleanup);

it('reads each page once, also while it is on its way', async () => {
  const text = Promise.withResolvers<object>();
  readBody.mockReturnValue(text.promise);
  const hook = show(0);
  hook.rerender({ shown: [page(0), page(1)] });
  expect(readBody.mock.calls.map(([, start]) => start as number)).toEqual([0, 1]);
  await act(async () => text.resolve({ text: 'x' }));
  expect([...hook.result.current.pages.keys()]).toEqual([0, 1]);
});

it('keeps the pages in view when it lets go of others', async () => {
  const hook = show(0);
  await act(async () => {});
  for (let start = 1; start <= 60; start++) {
    hook.rerender({ shown: [page(0), page(start)] });
    await act(async () => {});
  }
  const { pages } = hook.result.current;
  expect(pages.size).toBe(50);
  expect(pages.has(0)).toBe(true);
  expect(pages.has(1)).toBe(false);
  expect(readBody.mock.calls.filter(([, start]) => start === 0)).toHaveLength(1);
});
