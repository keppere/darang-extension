import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import type { MockSettings, MockStatus } from '@ext/http/shared/mock/mock.types';
import { delayProblem, portProblem } from '@ext/http/shared/mock/mockLimits';
import { planMock, routesOf } from '@ext/http/shared/mock/mockPlan';
import { errorMessage } from '@shared/utils/errors';
import { getOpenCollection } from '../collections/collections.store';
import {
  EMPTY_MOCK_VIEW,
  getCollectionView,
  type MockView
} from '../collections/collectionViews.store';
import { httpApi } from '../http.api';

const log = rootLog.child('http-mocks');

interface MocksStore {
  /** As main last said, by collection. */
  statuses: Readonly<Record<string, MockStatus>>;
  /** Why a running server still answers as before the last change. */
  updateProblems: Readonly<Record<string, string | undefined>>;
}

export const useMocksStore = create<MocksStore>(() => ({ statuses: {}, updateProblems: {} }));

/** The number typed, or `undefined` for an empty field. `NaN` is refused by every limit. */
const numberOf = (text: string): number | undefined => {
  const typed = text.trim();
  if (typed === '') return undefined;
  return /^\d{1,6}$/.test(typed) ? Number(typed) : NaN;
};

/** What was typed for a server, and what is wrong with it. */
export function mockInputs({ port, delay }: Pick<MockView, 'port' | 'delay'>) {
  const portNumber = numberOf(port);
  const delayMs = numberOf(delay) ?? 0;
  return {
    port: portNumber,
    delayMs,
    portProblem: portNumber === undefined ? undefined : portProblem(portNumber),
    delayProblem: delayProblem(delayMs)
  };
}

function settingsOf(collectionId: string): MockSettings {
  const collection = getOpenCollection(collectionId)?.collection;
  if (!collection) throw new Error('The collection is not open any more.');
  const { mock = EMPTY_MOCK_VIEW } = getCollectionView(collectionId);
  const { delayMs, delayProblem: problem } = mockInputs(mock);
  if (problem) throw new Error(problem);
  return {
    routes: routesOf(planMock(collection, mock.exampleIds)),
    delayMs,
    allowsWebPages: mock.allowsWebPages
  };
}

/** The read that was asked for last, by collection: one that ends later than it is out of date. */
const latestReads = new Map<string, number>();

/** Reads what main says about a server. */
export async function readMock(collectionId: string): Promise<void> {
  const read = (latestReads.get(collectionId) ?? 0) + 1;
  latestReads.set(collectionId, read);
  const status = await httpApi.mockStatus(collectionId);
  if (latestReads.get(collectionId) !== read) return;
  useMocksStore.setState(({ statuses }) => ({ statuses: { ...statuses, [collectionId]: status } }));
}

function setUpdateProblem(collectionId: string, problem: string | undefined): void {
  if (useMocksStore.getState().updateProblems[collectionId] === problem) return;
  useMocksStore.setState(({ updateProblems }) => ({
    updateProblems: { ...updateProblems, [collectionId]: problem }
  }));
}

/** Only for the user's click, or their yes to the assistant. Rejects with why it does not run. */
export async function startMock(collectionId: string): Promise<void> {
  const { port, portProblem: problem } = mockInputs(
    getCollectionView(collectionId).mock ?? EMPTY_MOCK_VIEW
  );
  if (problem) throw new Error(problem);
  setUpdateProblem(collectionId, undefined);
  await httpApi.startMock({ collectionId, port, ...settingsOf(collectionId) });
}

/** Gives a running server what the collection says now. */
export async function updateMock(collectionId: string): Promise<void> {
  try {
    await httpApi.updateMock(collectionId, settingsOf(collectionId));
    setUpdateProblem(collectionId, undefined);
  } catch (err) {
    setUpdateProblem(collectionId, errorMessage(err));
  }
}

/** Never rejects. Does nothing where none runs. */
export async function stopMock(collectionId: string): Promise<void> {
  try {
    await httpApi.stopMock(collectionId);
  } catch (err) {
    log.error('A mock server could not be stopped', err, { collectionId });
  }
}
