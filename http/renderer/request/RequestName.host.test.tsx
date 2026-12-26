// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RequestName } from './RequestName';

const onRename = vi.fn();
const name = () => screen.getByTestId('http-request-name');
const field = () => screen.getByLabelText<HTMLInputElement>('Request name');
beforeEach(() => {
  vi.clearAllMocks();
  render(
    <StrictMode>
      <RequestName name="Orders" title="Shop / Orders" onRename={onRename} />
    </StrictMode>
  );
});
afterEach(cleanup);

it('is edited by a double click, F2 or Enter, and not by one click', () => {
  // The first click of the pointer has a detail of 1, that of a key none.
  fireEvent.click(name(), { detail: 1 });
  expect(screen.queryByLabelText('Request name')).toBeNull();
  for (const start of [
    () => fireEvent.doubleClick(name()),
    () => fireEvent.keyDown(name(), { key: 'F2' }),
    () => fireEvent.click(name(), { detail: 0 })
  ]) {
    start();
    expect(document.activeElement).toBe(field());
    expect(field().value).toBe('Orders');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(document.activeElement).toBe(name());
  }
  expect(onRename).not.toHaveBeenCalled();
});

it('is saved once, by Enter or by leaving it', () => {
  fireEvent.doubleClick(name());
  fireEvent.change(field(), { target: { value: 'All orders' } });
  fireEvent.keyDown(field(), { key: 'Enter' });
  expect(onRename.mock.calls).toEqual([['All orders']]);
  fireEvent.doubleClick(name());
  fireEvent.change(field(), { target: { value: 'Others' } });
  fireEvent.blur(field());
  expect(onRename.mock.calls).toEqual([['All orders'], ['Others']]);
});
