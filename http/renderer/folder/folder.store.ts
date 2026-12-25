import { create } from 'zustand';
import { hostDialogs } from '@host/renderer/dialogs';
import { errorMessage } from '@shared/utils/errors';
import type {
  FolderChoices,
  FolderDirection,
  FolderPick,
  FolderPlan,
  FolderPlanRequest,
  FolderSide
} from '@ext/http/shared/folder/folder.types';
import { getOpenCollection } from '../collections/collections.store';
import { httpApi } from '../http.api';
import { stopMock } from '../mock/mocks.store';
import { collectionTextOf } from '../transfer/export.store';
import { addCollection } from '../transfer/saveImported';
import { replaceCollection, type ReplacedCollection } from './saveFromFolder';

/** A write or a read that the user looks at before it is done. */
export interface FolderSession {
  readonly direction: FolderDirection;
  readonly source: FolderPlanRequest['source'];
  readonly path: string;
  /** Left out for a folder that is opened as a new collection. */
  readonly collection?: ReplacedCollection;
  readonly choices: FolderChoices;
  /** The credentials the user wants in the files, by key. */
  readonly accepted: readonly string[];
  readonly plan?: FolderPlan;
  readonly busy?: 'planning' | 'applying';
  readonly error?: string;
}

interface FolderStore {
  /** The folder of each collection that has one on this device. */
  links: Readonly<Record<string, string>>;
  session?: FolderSession;
}

export const useFolderStore = create<FolderStore>(() => ({ links: {} }));

const current = (): FolderSession | undefined => useFolderStore.getState().session;

const isApplying = (): boolean => current()?.busy === 'applying';

const setLink = (collectionId: string, path: string): void =>
  useFolderStore.setState(({ links }) => ({ links: { ...links, [collectionId]: path } }));

const report = (title: string, err: unknown): Promise<void> =>
  hostDialogs.alert({ title, message: errorMessage(err) });

export async function loadFolderLinks(): Promise<void> {
  const links = await httpApi.listFolderLinks();
  useFolderStore.setState({
    links: Object.fromEntries(links.map(({ collectionId, path }) => [collectionId, path]))
  });
}

/** The collection as it is on screen. */
function readCollection(collectionId: string): ReplacedCollection {
  const text = collectionTextOf(collectionId);
  if (!text) throw new Error('The collection is not in your workspace any more.');
  return { collectionId, ...text, shown: getOpenCollection(collectionId)?.collection };
}

/**
 * Compares again. A session that was replaced meanwhile is no longer asked about. What was confirmed is asked again: another
 * credential can be in the same place now.
 */
async function plan(from: FolderSession): Promise<void> {
  // Something can have been started while the system's dialog was open.
  if (isApplying()) return;
  const asked: FolderSession = { ...from, accepted: [], busy: 'planning', error: undefined };
  useFolderStore.setState({ session: asked });
  const settle = (change: Partial<FolderSession>): void => {
    if (current() === asked) {
      useFolderStore.setState({ session: { ...asked, ...change, busy: undefined } });
    }
  };
  try {
    const collection = asked.collection && readCollection(asked.collection.collectionId);
    const { direction, source, choices } = asked;
    const result = await httpApi.planFolder({
      direction,
      source,
      choices,
      collection: collection && { name: collection.name, content: collection.content }
    });
    settle({ plan: result, collection });
  } catch (err) {
    settle({ plan: undefined, error: errorMessage(err) });
  }
}

export async function openFolderPlan(
  collectionId: string,
  direction: FolderDirection
): Promise<void> {
  const path = useFolderStore.getState().links[collectionId];
  if (path === undefined || isApplying()) return;
  try {
    const collection = readCollection(collectionId);
    await plan({
      direction,
      source: { collectionId },
      path,
      collection,
      choices: {},
      accepted: []
    });
  } catch (err) {
    await report('The folder cannot be compared', err);
  }
}

async function pickFolder(): Promise<FolderPick | undefined> {
  try {
    return await httpApi.pickFolder();
  } catch (err) {
    await report('The folder cannot be used', err);
    return undefined;
  }
}

const QUESTIONS: Record<Exclude<FolderPick['holds'], 'nothing'>, (pick: FolderPick) => string> = {
  collection: ({ path }) =>
    `${path} holds a collection already. Both are brought together: you see what differs before anything is changed.`,
  'other-files': ({ path, examples }) =>
    `${path} holds other files (${examples.join(', ')}). Darang puts the files of the collection beside them, and leaves them alone. An empty folder is easier to keep in order.`
};

/** Links a collection to a folder the user picks, and shows what would be written or read. */
export async function connectToFolder(collectionId: string): Promise<void> {
  if (isApplying()) return;
  const pick = await pickFolder();
  if (!pick) return;
  if (pick.holds !== 'nothing') {
    const isConfirmed = await hostDialogs.confirm({
      title: 'Connect to this folder?',
      message: QUESTIONS[pick.holds](pick),
      confirmText: 'Connect'
    });
    if (!isConfirmed) return;
  }
  try {
    const { path } = await httpApi.connectFolder(pick.pickId, collectionId);
    setLink(collectionId, path);
  } catch (err) {
    await report('The folder was not connected', err);
    return;
  }
  await openFolderPlan(collectionId, pick.holds === 'collection' ? 'read' : 'write');
}

export async function disconnectFolder(collectionId: string): Promise<void> {
  try {
    await httpApi.disconnectFolder(collectionId);
  } catch (err) {
    await report('The folder is still connected', err);
    return;
  }
  // It may serve what came from that folder.
  void stopMock(collectionId);
  useFolderStore.setState(({ links }) => ({
    links: Object.fromEntries(Object.entries(links).filter(([id]) => id !== collectionId))
  }));
}

/** Shows what is in a folder, to open it as a new collection. */
export async function openFromFolder(): Promise<void> {
  if (isApplying()) return;
  const pick = await pickFolder();
  if (!pick) return;
  const { pickId, path } = pick;
  await plan({ direction: 'read', source: { pickId }, path, choices: {}, accepted: [] });
}

export function closeFolderPlan(): void {
  if (!isApplying()) useFolderStore.setState({ session: undefined });
}

export async function lookAgain(): Promise<void> {
  const session = current();
  if (session && !session.busy) await plan(session);
}

/** Which side to keep for these conflicts. The changes are compared anew with it. */
export async function chooseSide(keys: readonly string[], side: FolderSide): Promise<void> {
  const session = current();
  if (!session || session.busy) return;
  const chosen = Object.fromEntries(keys.map(key => [key, side]));
  await plan({ ...session, choices: { ...session.choices, ...chosen } });
}

export function acceptSecret(key: string, isAccepted: boolean): void {
  const session = current();
  if (!session || session.busy) return;
  const others = session.accepted.filter(other => other !== key);
  useFolderStore.setState({
    session: { ...session, accepted: isAccepted ? [...others, key] : others }
  });
}

/** Why the changes cannot be made yet, or `undefined` when they can. */
export function applyProblem({
  direction,
  plan: shown,
  accepted
}: FolderSession): string | undefined {
  if (shown?.kind !== 'plan') return 'There is nothing to do.';
  if (shown.conflicts.some(({ choice }) => choice === undefined)) {
    return 'Choose which side to keep for each conflict.';
  }
  if (shown.changeCount === 0 && shown.conflicts.length === 0) return 'There is nothing to do.';
  if (direction === 'write' && shown.secrets.some(({ key }) => !accepted.includes(key))) {
    return 'Move each credential to an environment, or confirm it.';
  }
  return undefined;
}

async function read({ collection, path }: FolderSession, planId: string): Promise<void> {
  const text = await httpApi.takeFolder(planId);
  let collectionId = collection?.collectionId;
  if (collection) await replaceCollection(collection, text);
  else collectionId = await addCollection(text.name, text.content, undefined);
  if (collectionId === undefined) return;
  try {
    await httpApi.folderTaken(planId, collectionId);
    setLink(collectionId, path);
  } catch (err) {
    // It is saved. Doing it again would open the folder a second time.
    await report('The collection was read, but this was not noted down', err);
  }
}

/** Writes the folder or takes it over, as shown. */
export async function applyFolderPlan(): Promise<void> {
  const session = current();
  if (!session?.plan || session.busy || applyProblem(session)) return;
  if (session.plan.kind !== 'plan') return;
  const { planId } = session.plan;
  useFolderStore.setState({ session: { ...session, busy: 'applying', error: undefined } });
  try {
    if (session.direction === 'write') await httpApi.writeFolder(planId, [...session.accepted]);
    else await read(session, planId);
    useFolderStore.setState({ session: undefined });
  } catch (err) {
    useFolderStore.setState({ session: { ...session, error: errorMessage(err) } });
  }
}
