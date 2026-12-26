import type { ExtensionAiOutcome } from '@host/renderer/aiActions';
import { hostDialogs } from '@host/renderer/uiState';
import type { HttpMockServerAction } from '@ext/http/shared/ai';
import { planMock, routesOf } from '@ext/http/shared/mock/mockPlan';
import { getOpenCollection } from '../collections/collections.store';
import { changeMockView } from '../collections/collectionViews.store';
import { whenLoaded } from '../collections/collectionSync';
import { httpApi } from '../http.api';
import { startMock, stopMock } from '../mock/mocks.store';
import { openMockTab } from '../mock/mockTabs';
import { shownScript } from '../request/scripts/shownScript';
import { collectionNamed } from './namedCollection';

async function runningAddress(collectionId: string): Promise<string | undefined> {
  const { state } = await httpApi.mockStatus(collectionId);
  return state.kind === 'running' ? `http://127.0.0.1:${state.port}` : undefined;
}

/** Starts a collection's mock server after a yes, or stops it. Either way, its tab shows it. */
export async function runHttpMockServer({
  collectionId,
  state
}: HttpMockServerAction): Promise<ExtensionAiOutcome> {
  const { name } = collectionNamed(collectionId);
  openMockTab(collectionId);
  if (state === 'stop') {
    await stopMock(collectionId);
    if (await runningAddress(collectionId)) throw new Error('The mock server did not stop.');
    return { collectionId, state: 'stopped' };
  }
  const running = await runningAddress(collectionId);
  if (running) return { collectionId, state: 'running already', address: running };
  await whenLoaded(collectionId);
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection || routesOf(planMock(collection, {})).length === 0) {
    throw new Error(
      'No request of this collection has an example reply yet, so there is nothing to answer with. The user saves one with "Save as example" above a reply.'
    );
  }
  const isAccepted = await hostDialogs.confirm({
    title: `Start the mock server of ${shownScript(name)}?`,
    message:
      'The assistant wants to start it. It answers with the example replies saved in this collection, at an address on this computer only: 127.0.0.1. Web pages cannot read them.',
    confirmText: 'Start'
  });
  if (!isAccepted) return 'cancelled';
  // Also where the user ticked it before: a yes to the assistant is not one to every web page.
  changeMockView(collectionId, { allowsWebPages: false });
  await startMock(collectionId);
  const address = await runningAddress(collectionId);
  if (!address) throw new Error('The mock server ended right after it started.');
  return { collectionId, state: 'running', address };
}
