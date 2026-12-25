// @vitest-environment happy-dom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { api, events, alert } = vi.hoisted(() => ({
  alert: vi.fn(async () => undefined),
  events: new Set<() => void>(),
  api: {
    listCaptured: vi.fn(),
    revealCaptured: vi.fn(),
    removeCaptured: vi.fn(async () => {})
  }
}));
vi.mock('@ext/http/renderer/http.api', () => ({ httpApi: api }));
vi.mock('@host/renderer/uiState', () => ({ hostDialogs: { alert } }));
vi.mock('@host/renderer/ipc', () => ({
  onExtensionEvent: (_channel: string, listener: () => void) => {
    events.add(listener);
    return () => events.delete(listener);
  }
}));

import type { HttpCapture, HttpCheck } from '@ext/http/shared/collection.types';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { CaptureSection } from './CaptureSection';
import { ChecksSection } from './ChecksSection';
import { useCaptured } from './useCaptured';

const environment = {
  id: 'e1',
  name: 'Staging',
  baseUrl: 'https://{{host}}',
  variables: [{ id: 'v', name: 'host', value: 'a.test' }],
  secrets: [{ id: 's', name: 'apiKey' }]
} as unknown as HttpEnvironmentSummary;

/** What each section last asked to save. */
const saveChecks = vi.fn<(checks: HttpCheck[]) => void>();
const saveCaptures = vi.fn<(captures: HttpCapture[]) => void>();

function Checks({ start }: { start: HttpCheck[] }) {
  const [value, setValue] = useState(start);
  const change = (next: HttpCheck[]) => {
    saveChecks(next);
    setValue(next);
  };
  return <ChecksSection checks={value} onChange={change} hintOf={() => 'x'} />;
}
function Captures({ start }: { start: HttpCapture[] }) {
  const [value, setValue] = useState(start);
  const change = (next: HttpCapture[]) => {
    saveCaptures(next);
    setValue(next);
  };
  return (
    <CaptureSection
      captures={value}
      onChange={change}
      environment={environment}
      collectionVariables={[]}
      captured={useCaptured('e1')}
    />
  );
}
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  api.listCaptured.mockReset().mockResolvedValue([]);
  api.revealCaptured.mockReset().mockResolvedValue('tok-123');
  api.removeCaptured.mockClear();
});
afterEach(cleanup);

it('adds, changes, turns off and removes a check', () => {
  render(
    <StrictMode>
      <Checks start={[]} />
    </StrictMode>
  );
  press('Add check');
  expect(saveChecks.mock.lastCall?.[0]).toMatchObject([
    { kind: 'status', operator: 'in-range', expected: '2xx' }
  ]);
  type('Expected value of Status', '3xx');
  fireEvent.click(screen.getByLabelText('Use the check of Status'));
  expect(saveChecks.mock.lastCall?.[0]).toMatchObject([{ expected: '3xx', enabled: false }]);
  press('Remove the check of Status');
  expect(saveChecks.mock.lastCall?.[0]).toEqual([]);
});

it('warns about a credential written into a check, and keeps one it does not know', () => {
  render(
    <StrictMode>
      <Checks
        start={[
          {
            kind: 'body',
            id: 'b',
            path: '$.access_token',
            operator: 'equals',
            expected: 'typed-in'
          },
          { kind: 'unsupported', id: 'u', original: { kind: 'later' } }
        ]}
      />
    </StrictMode>
  );
  expect(screen.getByText(/saved in the collection as plain text/)).toBeTruthy();
  type('Expected value of $.access_token', '{{token}}');
  expect(screen.queryByText(/saved in the collection as plain text/)).toBeNull();
  expect(screen.getByText(/does not know this check/)).toBeTruthy();
  expect(saveChecks.mock.lastCall?.[0][1]).toEqual({
    kind: 'unsupported',
    id: 'u',
    original: { kind: 'later' }
  });
});

it('says which variables cannot take a captured value', () => {
  render(
    <StrictMode>
      <Captures start={[]} />
    </StrictMode>
  );
  press('Add value');
  type('Variable to save it in', 'apiKey');
  expect(screen.getByText(/is a secret of the environment/)).toBeTruthy();
  type('Variable to save it in', 'host');
  expect(screen.getByText(/where requests go/)).toBeTruthy();
  type('Variable to save it in', 'session');
  expect(screen.queryByText(/where requests go/)).toBeNull();
  expect(saveCaptures.mock.lastCall?.[0]).toMatchObject([
    { kind: 'body', variable: 'session', path: '$.' }
  ]);
});

it('lists the kept values, and shows one only when asked', async () => {
  render(
    <StrictMode>
      <Captures start={[]} />
    </StrictMode>
  );
  await waitFor(() => expect(api.listCaptured).toHaveBeenCalled());
  expect(screen.queryByTestId('http-captured')).toBeNull();
  api.listCaptured.mockResolvedValue([{ name: 'session', capturedAt: 1, from: 'Log in' }]);
  await act(async () => events.forEach(listener => listener()));
  expect((await screen.findByTestId('http-captured-value')).textContent).toBe('••••');
  press('Show the value of session');
  await waitFor(() =>
    expect(screen.getByTestId('http-captured-value').textContent).toBe('tok-123')
  );
  // Another value under the same name is hidden again.
  api.listCaptured.mockResolvedValue([{ name: 'session', capturedAt: 2, from: 'Log in' }]);
  await act(async () => events.forEach(listener => listener()));
  await waitFor(() => expect(screen.getByTestId('http-captured-value').textContent).toBe('••••'));
  press('Clear session');
  expect(api.removeCaptured).toHaveBeenCalledWith('e1', 'session');
  press('Clear all');
  expect(api.removeCaptured).toHaveBeenCalledWith('e1', undefined);
  cleanup();
  expect(events.size).toBe(0);
});
