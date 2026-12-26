// @vitest-environment happy-dom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { httpApi, allowed } = vi.hoisted(() => {
  const allowed = new Set<string>();
  return {
    allowed,
    httpApi: {
      checkScripts: vi.fn(async (texts: string[]) => texts.map(text => allowed.has(text))),
      allowScripts: vi.fn(async (texts: string[]) => texts.forEach(text => allowed.add(text)))
    }
  };
});
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi }));

import { ensureScriptsAllowed, reviewedScripts } from './allowScripts';
import { ScriptReviewHost } from './ScriptReviewHost';
import { noteTyped } from './typedScripts';

const request = (name: string, before?: string, after?: string) => ({
  name,
  scripts: {
    before: before === undefined ? undefined : { text: before },
    after: after === undefined ? undefined : { text: after }
  }
});
const ask = (...requests: ReturnType<typeof request>[]) => {
  const answer = vi.fn<(isAllowed: boolean) => void>();
  void ensureScriptsAllowed(requests, 'send').then(answer);
  return answer;
};
const shown = () => screen.queryAllByTestId('http-script-to-read').map(el => el.textContent);

beforeEach(() => {
  allowed.clear();
  vi.clearAllMocks();
  render(
    <StrictMode>
      <ScriptReviewHost />
    </StrictMode>
  );
});
afterEach(cleanup);

it('asks nothing where there is no script', async () => {
  expect(await ensureScriptsAllowed([{ name: 'A' }, request('B', ' \n')], 'send')).toBe(true);
  expect(httpApi.checkScripts).not.toHaveBeenCalled();
});

it('allows what was typed here without a question, and only that text', async () => {
  noteTyped('x/before', '', 'typed-1');
  noteTyped('x/before', 'typed-1', 'typed-12');
  expect(await ensureScriptsAllowed([request('A', 'typed-12')], 'send')).toBe(true);
  expect(httpApi.allowScripts).toHaveBeenCalledExactlyOnceWith(['typed-12']);
});

it('shows a script from elsewhere, and starts on Cancel, which allows nothing', async () => {
  noteTyped('y/before', '', 'own-1');
  const answer = ask(request('Log in', 'own-1', 'foreign-1'));
  const cancel = await screen.findByTestId('http-scripts-cancel');
  expect(shown()).toEqual([
    expect.stringMatching(/^Log inAfter the reply, 1 line, 9 charactersforeign-1$/)
  ]);
  await waitFor(() => expect(document.activeElement).toBe(cancel));
  await act(async () => void fireEvent.click(cancel));
  expect(answer).toHaveBeenCalledWith(false);
  expect(httpApi.allowScripts).not.toHaveBeenCalled();
  expect(shown()).toEqual([]);
});

it('allows exactly what was shown, and does not ask about it again', async () => {
  const answer = ask(request('Log in', 'foreign-2'));
  await act(async () => void fireEvent.click(await screen.findByTestId('http-scripts-allow')));
  await waitFor(() => expect(answer).toHaveBeenCalledWith(true));
  expect(httpApi.allowScripts).toHaveBeenCalledExactlyOnceWith(['foreign-2']);
  expect(await ensureScriptsAllowed([request('Other', undefined, 'foreign-2')], 'send')).toBe(true);
});

it('asks about a script from elsewhere the user changed, until the original is allowed', async () => {
  noteTyped('z/before', 'foreign-3', 'foreign-3 changed');
  const answer = ask(request('A', 'foreign-3 changed'));
  await act(async () => void fireEvent.click(await screen.findByTestId('http-scripts-cancel')));
  expect(answer).toHaveBeenCalledWith(false);
  allowed.add('foreign-3');
  expect(await ensureScriptsAllowed([request('A', 'foreign-3 changed')], 'send')).toBe(true);
});

it('closing the question is a no, and the next one follows it', async () => {
  const first = ask(request('One', 'foreign-4'));
  const second = ask(request('Two', 'foreign-5'));
  await waitFor(() => expect(shown()).toEqual([expect.stringContaining('foreign-4')]));
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Close dialog' })));
  expect(first).toHaveBeenCalledWith(false);
  await waitFor(() => expect(shown()).toEqual([expect.stringContaining('foreign-5')]));
  await act(async () => void fireEvent.click(screen.getByTestId('http-scripts-cancel')));
  expect(second).toHaveBeenCalledWith(false);
});

it('does not ask twice about a script that the question before was about', async () => {
  const first = ask(request('One', 'foreign-6'));
  const second = ask(request('Two', 'foreign-6'));
  await act(async () => void fireEvent.click(await screen.findByTestId('http-scripts-allow')));
  await waitFor(() => expect(second).toHaveBeenCalledWith(true));
  expect(first).toHaveBeenCalledWith(true);
  expect(shown()).toEqual([]);
});

it('shows a script that several requests have once, under their names', () => {
  const requests = [request('A', 's', 't'), request('B', 's'), request('C', 'known')];
  expect(reviewedScripts(requests, new Set(['s', 't']))).toEqual([
    { phase: 'before', text: 's', requestNames: ['A', 'B'] },
    { phase: 'after', text: 't', requestNames: ['A'] }
  ]);
});
