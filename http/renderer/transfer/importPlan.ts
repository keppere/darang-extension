import { errorMessage } from '@shared/utils/errors';
import type { HttpEnvironmentSummary, ProjectLink } from '@ext/http/shared/environmentSummary';
import type {
  ImportedContent,
  ImportPreview,
  StoredSecrets,
  StoreSecretsRequest
} from '@ext/http/shared/transfer/import.types';
import type { RequestRef } from '../request/sends.store';

/** Where the user started from. It decides what is chosen at first. */
export interface ImportContext {
  collectionId?: string;
  environmentId?: string;
  /** The request a command is to fill. */
  ref?: RequestRef;
}

/** Stand among the ids of environments and collections, which are UUIDs. */
export const NEW_ENVIRONMENT = 'new';
export const NO_ENVIRONMENT = 'none';
export const NO_COLLECTION = 'none';

export interface ImportForm {
  name: string;
  /** An environment's id, `NEW_ENVIRONMENT` or `NO_ENVIRONMENT`. */
  secretsGoTo: string;
  environmentName: string;
  serverIndex: number;
  /** For secrets that came without a value, by name. */
  typedValues: Record<string, string>;
  /** Where a single request goes: a collection's id, or `NO_COLLECTION`. */
  collectionId: string;
}

/** Whether there is anything an environment would get. */
export const needsEnvironment = ({ kind, secrets, environments }: ImportPreview): boolean =>
  kind !== 'environment' && secrets.length + environments.length > 0;

function firstTarget(preview: ImportPreview, environmentId: string | undefined): string {
  if (preview.kind === 'environment') return NEW_ENVIRONMENT;
  return needsEnvironment(preview) ? (environmentId ?? NEW_ENVIRONMENT) : NO_ENVIRONMENT;
}

export function initialForm(
  preview: ImportPreview,
  { collectionId, environmentId }: ImportContext
): ImportForm {
  const [server] = preview.environments;
  return {
    name: preview.name,
    secretsGoTo: firstTarget(preview, environmentId),
    environmentName: server?.name || preview.name,
    serverIndex: 0,
    typedValues: {},
    collectionId: collectionId ?? NO_COLLECTION
  };
}

export interface FormProblem {
  field: 'name' | 'secretsGoTo' | 'environmentName';
  message: string;
}

/**
 * What stops the import, to be shown under the field it is about. Given `environments`, the chosen one has to be among
 * them: it can be deleted or locked while the form is open.
 */
export function formProblem(
  { kind }: ImportPreview,
  form: ImportForm,
  { ref }: ImportContext,
  environments?: readonly Pick<HttpEnvironmentSummary, 'id' | 'problem'>[]
): FormProblem | undefined {
  if (!(kind === 'request' && ref) && form.name.trim() === '') {
    return { field: 'name', message: 'Enter a name.' };
  }
  const { secretsGoTo } = form;
  const isSaved = secretsGoTo !== NEW_ENVIRONMENT && secretsGoTo !== NO_ENVIRONMENT;
  if (isSaved && environments?.some(e => e.id === secretsGoTo && !e.problem) === false) {
    return {
      field: 'secretsGoTo',
      message: 'This environment can no longer be used. Choose another place.'
    };
  }
  const makesEnvironment = kind !== 'environment' && form.secretsGoTo === NEW_ENVIRONMENT;
  return makesEnvironment && form.environmentName.trim() === ''
    ? { field: 'environmentName', message: 'Enter a name.' }
    : undefined;
}

/** What to store before the import is saved, or `undefined` for nothing. */
export function secretsToStore(
  preview: ImportPreview,
  form: ImportForm,
  { reservedNames, projects }: { reservedNames: string[]; projects?: ProjectLink[] }
): StoreSecretsRequest | undefined {
  const { importId, kind } = preview;
  const { typedValues, secretsGoTo } = form;
  const common = {
    importId,
    typedValues: secretsGoTo === NO_ENVIRONMENT ? {} : typedValues,
    reservedNames
  };
  if (kind === 'environment') {
    return {
      ...common,
      target: { kind: 'new-environment', name: form.name.trim(), projects },
      includesSecrets: secretsGoTo !== NO_ENVIRONMENT
    };
  }
  if (secretsGoTo === NO_ENVIRONMENT) return undefined;
  if (secretsGoTo === NEW_ENVIRONMENT) {
    const { serverIndex } = form;
    const name = form.environmentName.trim();
    return {
      ...common,
      target: { kind: 'new-environment', name, projects, serverIndex },
      includesSecrets: true
    };
  }
  return {
    ...common,
    target: { kind: 'environment', environmentId: secretsGoTo },
    includesSecrets: true
  };
}

export interface ImportSteps {
  store(request: StoreSecretsRequest): Promise<StoredSecrets>;
  take(importId: string, names: StoredSecrets['names']): Promise<ImportedContent>;
  save(content: ImportedContent, environmentId: string | undefined): Promise<void>;
}

/** `stored` is what is in an environment now, also when the import failed after that. */
export type ImportOutcome =
  { ok: true; stored?: StoredSecrets } | { ok: false; message: string; stored?: StoredSecrets };

const THING = { collection: 'collection', request: 'request', environment: 'environment' } as const;

/**
 * Secrets first: a collection whose references lead nowhere would look finished. Given `stored` from an attempt that
 * failed later, they are not stored again.
 */
export async function runImport(
  preview: ImportPreview,
  toStore: StoreSecretsRequest | undefined,
  steps: ImportSteps,
  alreadyStored?: StoredSecrets
): Promise<ImportOutcome> {
  let stored = alreadyStored;
  if (!stored && toStore) {
    try {
      stored = await steps.store(toStore);
    } catch (err) {
      return { ok: false, message: `Nothing was saved. ${errorMessage(err)}` };
    }
  }
  if (preview.kind === 'environment') return { ok: true, stored };
  try {
    const content = await steps.take(preview.importId, stored?.names ?? []);
    await steps.save(content, stored?.environmentId);
    return { ok: true, stored };
  } catch (err) {
    const message = `The ${THING[preview.kind]} was not saved. ${errorMessage(err)}`;
    return { ok: false, message, stored };
  }
}
