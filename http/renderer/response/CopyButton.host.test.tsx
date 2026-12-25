// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { copy, alert } = vi.hoisted(() => ({
  copy: vi.fn(async (_text: string) => ({ success: true })),
  alert: vi.fn(async () => undefined)
}));
vi.mock('@host/renderer/uiState', () => ({
  hostDialogs: { alert },
  writeHostClipboardText: copy
}));

import { CopyButton } from './CopyButton';

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function show(read: () => Promise<string>) {
  return render(
    <StrictMode>
      <CopyButton label="Copy it" read={read} />
    </StrictMode>
  );
}
const press = () => fireEvent.click(screen.getByRole('button', { name: 'Copy it' }));

it('reads once, however often it is pressed', async () => {
  const text = Promise.withResolvers<string>();
  const read = vi.fn(() => text.promise);
  show(read);
  press();
  press();
  expect(read).toHaveBeenCalledOnce();
  text.resolve('text');
  await waitFor(() => expect(copy).toHaveBeenCalledWith('text'));
  await screen.findByRole('button', { name: 'Copied' });
});

it('says and copies nothing once it is gone', async () => {
  for (const settle of ['resolve', 'reject'] as const) {
    const text = Promise.withResolvers<string>();
    const { unmount } = show(() => text.promise);
    press();
    unmount();
    text[settle]('too late');
    await act(async () => {});
  }
  expect(alert).not.toHaveBeenCalled();
  expect(copy).not.toHaveBeenCalled();
});
