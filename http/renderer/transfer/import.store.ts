import { create } from 'zustand';
import { log as rootLog } from '@host/renderer/log';
import { bestEffort } from '@shared/utils/async';
import { errorMessage } from '@shared/utils/errors';
import type { ImportPreview, StoredSecrets } from '@ext/http/shared/transfer/import.types';
import { useEnvironmentsStore } from '../environments.store';
import { httpApi } from '../http.api';
import { activeWorkspaceProjects } from '@host/renderer/workspaceScope';
import {
  formProblem,
  initialForm,
  runImport,
  secretsToStore,
  type ImportContext,
  type ImportForm
} from './importPlan';
import { reservedNamesIn, saveImported, startEnvironmentOf } from './saveImported';

const log = rootLog.child('http-import');

/** As main allows; asked here first because a dropped file is read in the window. */
const MAX_FILE_BYTES = 20 * 1024 * 1024;

/** One import, from choosing a file until it is saved. The dialog shows it and holds nothing itself. */
export interface ImportSession {
  readonly context: ImportContext;
  readonly busy?: 'reading' | 'saving';
  readonly error?: string;
  /** What was read. Without it, the dialog asks for a file or a text. */
  readonly read?: { readonly preview: ImportPreview; readonly form: ImportForm };
  /** What an attempt that failed later put into an environment. */
  readonly stored?: StoredSecrets;
}

export const useImportStore = create<{ session?: ImportSession }>(() => ({}));

const current = (): ImportSession | undefined => useImportStore.getState().session;

/** Of the import `context` belongs to: an answer can come after the dialog was closed, or opened again. */
function patch(context: ImportContext, change: Partial<ImportSession>): boolean {
  const session = current();
  if (session?.context !== context) return false;
  useImportStore.setState({ session: { ...session, ...change } });
  return true;
}

const forget = (preview: ImportPreview): void =>
  void bestEffort(httpApi.forgetImport(preview.importId), 'let go of an import', log);

/** Opens the dialog. A preview is one that was read already. */
export function openImport(context: ImportContext = {}, preview?: ImportPreview): void {
  if (current()?.busy) {
    if (preview) forget(preview);
    return;
  }
  closeImport();
  const own = { ...context, environmentId: startEnvironmentOf(context) };
  useImportStore.setState({
    session: { context: own, read: preview && { preview, form: initialForm(preview, own) } }
  });
}

/** Does nothing while the import is being saved: it could not be stopped halfway. */
export function closeImport(): void {
  const session = current();
  if (!session || session.busy === 'saving') return;
  if (session.read) forget(session.read.preview);
  useImportStore.setState({ session: undefined });
}

async function read(readPreview: () => Promise<ImportPreview | undefined>): Promise<void> {
  const session = current();
  if (!session || session.busy) return;
  const { context } = session;
  patch(context, { busy: 'reading', error: undefined });
  try {
    const preview = await readPreview();
    const isShown = patch(context, {
      busy: undefined,
      read: preview && { preview, form: initialForm(preview, context) }
    });
    if (preview && !isShown) forget(preview);
  } catch (err) {
    patch(context, { busy: undefined, error: errorMessage(err) });
  }
}

export const readPickedFile = (): Promise<void> => read(() => httpApi.readImport());
export const readPastedText = (text: string): Promise<void> => read(() => httpApi.readImport(text));
export const readDroppedFile = (file: File): Promise<void> =>
  read(async () => {
    if (file.size > MAX_FILE_BYTES) {
      throw new Error('The file is larger than the 20 MB import limit.');
    }
    return httpApi.readImport(await file.text());
  });

/** Back to choosing a file. */
export function chooseAnother(): void {
  const session = current();
  if (!session?.read || session.busy) return;
  forget(session.read.preview);
  useImportStore.setState({ session: { context: session.context } });
}

export function changeImportForm(change: Partial<ImportForm>): void {
  const session = current();
  if (!session?.read) return;
  const { preview, form } = session.read;
  patch(session.context, { read: { preview, form: { ...form, ...change } } });
}

export async function saveImport(): Promise<void> {
  const session = current();
  if (!session?.read || session.busy) return;
  const { context, stored: alreadyStored } = session;
  const { preview, form } = session.read;
  const { environments } = useEnvironmentsStore.getState();
  if (formProblem(preview, form, context, alreadyStored ? undefined : environments)) return;
  patch(context, { busy: 'saving', error: undefined });
  const toStore = secretsToStore(preview, form, {
    reservedNames: preview.kind === 'request' ? reservedNamesIn(context, form) : [],
    projects: activeWorkspaceProjects()
  });
  const steps = {
    store: httpApi.storeImportSecrets,
    take: httpApi.takeImport,
    save: saveImported(context, form, preview)
  };
  const outcome = await runImport(preview, toStore, steps, alreadyStored);
  if (outcome.stored && !alreadyStored) await useEnvironmentsStore.getState().load();
  if (outcome.ok) {
    patch(context, { busy: undefined });
    closeImport();
  } else {
    patch(context, {
      busy: undefined,
      error: outcome.message,
      stored: outcome.stored,
      // They are sealed by now, and are not asked for again.
      read: { preview, form: outcome.stored ? { ...form, typedValues: {} } : form }
    });
  }
}
