import { expect, it, vi } from 'vitest';
import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import type { EnvironmentSource } from '@ext/http/shared/itemEnvironment';
import { openHttpAccess } from './httpAccess';

const environments = [
  { id: 'e1', name: 'Staging' },
  { id: 'e2', name: 'Live' }
] as HttpEnvironmentSummary[];

async function open() {
  const sendUnattended = vi.fn(async () => ({ kind: 'cancelled' }));
  const opened = await openHttpAccess(
    {
      listEnvironments: async () => environments,
      runner: { sendUnattended },
      engine: {},
      live: { openIn: () => [] }
    } as never,
    'e1'
  );
  if (!opened.ok) throw new Error('not open');
  const send = (environmentId: string | undefined, source: EnvironmentSource) =>
    opened.access.send(
      {
        request: { method: 'GET', url: '{{baseUrl}}', params: [], headers: [] },
        collectionVariables: [],
        ownEnvironment: environmentId === undefined ? undefined : { environmentId, source }
      },
      { signal: new AbortController().signal, approve: async () => true }
    );
  return { send, sendUnattended };
}

it('sends what names no environment, or this one', async () => {
  const { send, sendUnattended } = await open();
  await send(undefined, { kind: 'outer' });
  await send('e1', { kind: 'request' });
  expect(sendUnattended).toHaveBeenCalledTimes(2);
  expect(sendUnattended.mock.lastCall).toMatchObject([{ environmentId: 'e1' }, {}]);
  expect((sendUnattended.mock.lastCall as unknown[])[0]).not.toHaveProperty('ownEnvironment');
});

it('refuses another environment, and names it', async () => {
  const { send, sendUnattended } = await open();
  await expect(send('e2', { kind: 'request' })).rejects.toThrow('"Live" (e2), not "Staging"');
  await expect(send('gone', { kind: 'folder', id: 'f', name: 'Users' })).rejects.toThrow(
    'Its folder "Users" names an environment that is not on this device'
  );
  expect(sendUnattended).not.toHaveBeenCalled();
});
