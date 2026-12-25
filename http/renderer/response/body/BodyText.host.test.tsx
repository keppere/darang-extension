// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { api } = vi.hoisted(() => ({ api: { indexBody: vi.fn(), readBody: vi.fn() } }));
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi: api }));

import { BodyText } from './BodyText';
import { scrollScale } from './scrollScale';

const ROWS = 1_000_000;
const ROW_PX = 18;
const VIEW_PX = 400;
const page = (start: number) => ({
  start,
  end: start + 1,
  rows: ROWS,
  lines: ROWS,
  isContinued: false
});

beforeEach(() => {
  api.readBody.mockResolvedValue({ text: '' });
});
afterEach(cleanup);

it('follows every step of the wheel, and the scrollbar as more rows are found', async () => {
  const more = Promise.withResolvers<object>();
  api.indexBody.mockImplementation((_id: string, from: number) =>
    from === 0 ? Promise.resolve({ pages: [page(0)], longestRow: 5, next: 1 }) : more.promise
  );
  render(
    <StrictMode>
      <BodyText bodyId="b" label="Body" matches={[]} />
    </StrictMode>
  );
  await act(async () => {});
  const text = screen.getByTestId('http-body-text');
  act(() => {
    for (const deltaX of [0, 30]) {
      text.dispatchEvent(new WheelEvent('wheel', { deltaY: 90_000, deltaX, cancelable: true }));
    }
  });
  const scrollTopFor = (rows: number) => scrollScale(rows * ROW_PX, VIEW_PX).scrollTopOf(180_000);
  expect(text.scrollTop).toBeCloseTo(scrollTopFor(ROWS));
  expect(text.scrollLeft).toBe(30);

  await act(async () => more.resolve({ pages: [page(1)], longestRow: 5 }));
  expect(text.scrollTop).toBeCloseTo(scrollTopFor(2 * ROWS));
});
