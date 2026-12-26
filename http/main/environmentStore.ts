import { randomUUID } from 'crypto';
import type { HttpAuth } from '../shared/collection.types';
import {
  credentialOf,
  gateCredential,
  withCredential,
  SIGN_IN_CREDENTIALS,
  type SignInCredential
} from '../shared/credentialFields';
import type { DbEnvironment } from '@shared/types/connection.types';
import {
  requestSync,
  requireUserId,
  secretKeyService,
  waitForRotation,
  SealedConnectionStore,
  type SealedConnectionRow
} from '@host/main/sealedConnections';
import {
  certificateFilesOf,
  DEFAULT_NETWORK,
  parseEnvironment,
  type HttpEnvironment
} from '../shared/environment';
import {
  changedSecrets,
  environmentProblems,
  isLocalOnlyEnvironment
} from '../shared/environmentRules';
import {
  HTTP_CONNECTION_KIND,
  type HttpEnvironmentChange,
  type HttpEnvironmentSummary,
  type NewSecrets,
  type ProjectLink
} from '../shared/environmentSummary';
import { ungrantedCertificates } from '../shared/fileGrants';
import { changedNetwork, networkFormOf } from '../shared/networkForm';
import { originOf } from '../shared/origins';
import { SecretAllocator } from '../shared/transfer/secretAllocator';
import { FileGrants } from './fileGrants';

/** What is sealed: the environment, and the tag and colour every connection has. */
type SealedFields = Record<string, unknown> & { environment?: DbEnvironment; color?: string };

const SYNC_DELAY_MS = 500;

const listRows = (userId: string): SealedConnectionRow[] =>
  SealedConnectionStore.list(userId, { only: HTTP_CONNECTION_KIND });

function isLocalOnly(fields: SealedFields): boolean {
  const parsed = parseEnvironment(fields);
  return parsed.ok && isLocalOnlyEnvironment(parsed.environment);
}

const openRows = (userId: string, rows: SealedConnectionRow[], secretKey: string) =>
  SealedConnectionStore.decryptAsync<SealedFields>(userId, rows, secretKey, isLocalOnly);

function closedSummary(
  { id, name, projects }: SealedConnectionRow,
  problem: 'locked' | 'unreadable'
): HttpEnvironmentSummary {
  return {
    id,
    name,
    projects,
    baseUrl: '',
    variables: [],
    secrets: [],
    allowedOrigins: [],
    asksBeforeChanges: true,
    network: networkFormOf(DEFAULT_NETWORK),
    unpickedFiles: [],
    problem
  };
}

/** For the window: without a credential that is no reference, and without what this version cannot read. */
function shownSignIn(auth: HttpAuth | undefined): HttpAuth | undefined {
  if (auth?.kind === 'unsupported') return { kind: 'unsupported', original: {} };
  return (
    auth &&
    SIGN_IN_CREDENTIALS.reduce<HttpAuth>(
      (shown, field) =>
        withCredential(shown, gateCredential(credentialOf(auth, field) ?? '').saved, field),
      auth
    )
  );
}

function changedSignIn(
  stored: HttpAuth | undefined,
  auth: HttpAuth | undefined
): HttpAuth | undefined {
  if (!auth || auth.kind === 'unsupported') return stored;
  if (auth.kind === 'none' || auth.kind === 'inherit') return undefined;
  const isHeld = (field: SignInCredential): boolean =>
    gateCredential(credentialOf(auth, field) ?? '').held !== undefined;
  if (SIGN_IN_CREDENTIALS.some(isHeld)) {
    throw new Error('Keep the password, token or key of the sign-in as a secret.');
  }
  return auth;
}

/** Names each field it passes on: a spread would hand the window whatever a later version seals. */
function summaryOf(row: SealedConnectionRow, fields: SealedFields): HttpEnvironmentSummary {
  const parsed = parseEnvironment(fields);
  if (!parsed.ok) return closedSummary(row, 'unreadable');
  const { baseUrl, variables, secrets, allowedOrigins, auth, asksBeforeChanges, network } =
    parsed.environment;
  return {
    id: row.id,
    name: row.name,
    projects: row.projects,
    environment: fields.environment,
    color: fields.color,
    baseUrl,
    variables,
    secrets: secrets.map(({ id, name }) => ({ id, name })),
    allowedOrigins,
    auth: shownSignIn(auth),
    asksBeforeChanges,
    network: networkFormOf(network),
    unpickedFiles: ungrantedCertificates(network, FileGrants.ofEnvironment(row.id))
  };
}

export async function listEnvironments(): Promise<HttpEnvironmentSummary[]> {
  const userId = await requireUserId();
  const rows = listRows(userId);
  const secretKey = await secretKeyService.getSecretKey();
  const result = secretKey ? await openRows(userId, rows, secretKey) : null;
  if (!result) return rows.map(row => closedSummary(row, 'locked'));
  return [
    ...result.opened.map(({ row, fields }) => summaryOf(row, fields)),
    ...result.corrupt.map(row => closedSummary(row, 'locked'))
  ];
}

/** What a saved connection of any kind is called. */
export async function savedConnectionName(id: string): Promise<string | undefined> {
  const rows = SealedConnectionStore.list(await requireUserId(), { except: [] });
  return rows.find(row => row.id === id)?.name;
}

interface OpenedEnvironment {
  row: SealedConnectionRow;
  fields: SealedFields;
  environment: HttpEnvironment;
}

async function openEnvironment(
  userId: string,
  id: string,
  secretKey: string
): Promise<OpenedEnvironment> {
  const row = listRows(userId).find(candidate => candidate.id === id);
  if (!row) throw new Error('This environment no longer exists.');
  const opened = (await openRows(userId, [row], secretKey))?.opened[0];
  if (!opened)
    throw new Error(
      'Your master secret key cannot open this environment. If the workspace is locked, unlock it on Home.'
    );
  const parsed = parseEnvironment(opened.fields);
  if (!parsed.ok) {
    throw new Error(
      'This version of Darang cannot read this environment. Update Darang to use it.'
    );
  }
  return { ...opened, environment: parsed.environment };
}

async function unlocked(): Promise<{ userId: string; secretKey: string }> {
  const userId = await requireUserId();
  const secretKey = await secretKeyService.getSecretKey();
  if (!secretKey) throw new Error('Unlock your master secret key first.');
  return { userId, secretKey };
}

/** An environment with its secrets, for filling in a request. */
export async function openForSending(id: string): Promise<HttpEnvironment> {
  const { userId, secretKey } = await unlocked();
  return (await openEnvironment(userId, id, secretKey)).environment;
}

let lastWrite: Promise<unknown> = Promise.resolve();

/** One write at a time: each reads what is stored and writes it back changed. */
function inTurn<T>(write: () => Promise<T>): Promise<T> {
  const result = lastWrite.then(write, write);
  lastWrite = result.catch(() => undefined);
  return result;
}

/** Waits for a key change to end first, so the row is sealed under the key that will open it. */
async function prepareWrite(): Promise<{ userId: string; secretKey: string }> {
  await waitForRotation();
  return unlocked();
}

/** The environment a change makes, checked. Secrets the change has no value for keep the stored one. */
function changedEnvironment(
  stored: OpenedEnvironment | undefined,
  change: HttpEnvironmentChange
): HttpEnvironment {
  const secrets = changedSecrets(stored?.environment.secrets ?? [], change);
  if (!secrets.ok) throw new Error(`Enter a value for the secret "${secrets.withoutValue}".`);
  const parsed = parseEnvironment({
    ...stored?.environment,
    baseUrl: change.baseUrl.trim(),
    variables: change.variables.map(variable => ({ ...variable, name: variable.name.trim() })),
    secrets: secrets.secrets,
    allowedOrigins: change.allowedOrigins,
    auth: changedSignIn(stored?.environment.auth, change.auth),
    asksBeforeChanges: change.asksBeforeChanges,
    network: changedNetwork(stored?.environment.network ?? DEFAULT_NETWORK, change.network)
  });
  if (!parsed.ok) throw new Error('This environment could not be saved.');
  const [problem] = environmentProblems({
    ...parsed.environment,
    network: change.network
  });
  if (problem) throw new Error(problem.message);
  return parsed.environment;
}

/** What the dialog would save, for its Test button. */
export async function openChanged(change: HttpEnvironmentChange): Promise<HttpEnvironment> {
  if (change.id === undefined) return changedEnvironment(undefined, change);
  const { userId, secretKey } = await unlocked();
  return changedEnvironment(await openEnvironment(userId, change.id, secretKey), change);
}

export function saveEnvironment(change: HttpEnvironmentChange): Promise<{ id: string }> {
  return inTurn(async () => {
    const { userId, secretKey } = await prepareWrite();
    const stored =
      change.id === undefined ? undefined : await openEnvironment(userId, change.id, secretKey);
    const name = change.name.trim();
    if (name === '') throw new Error('Give the environment a name.');
    const environment = changedEnvironment(stored, change);
    const row = {
      id: stored?.row.id ?? randomUUID(),
      name,
      kind: HTTP_CONNECTION_KIND,
      // Over what is stored, not over what was read from it: that can be shaped to fit this version.
      config: {
        ...stored?.fields,
        baseUrl: environment.baseUrl,
        variables: environment.variables,
        secrets: environment.secrets,
        allowedOrigins: [
          ...new Set(environment.allowedOrigins.flatMap(entry => originOf(entry) ?? []))
        ],
        // Read, a sign-in this version does not know is no longer what was stored.
        auth: environment.auth?.kind === 'unsupported' ? stored?.fields.auth : environment.auth,
        asksBeforeChanges: environment.asksBeforeChanges,
        network: environment.network,
        environment: change.environment,
        color: change.color
      },
      projectIds: (stored?.row.projects ?? change.projects ?? []).map(project => project.id),
      localOnly: isLocalOnlyEnvironment(environment)
    };
    if (stored) await SealedConnectionStore.update(userId, secretKey, row);
    else await SealedConnectionStore.insert(userId, secretKey, row);
    FileGrants.save(row.id, certificateFilesOf(environment.network));
    requestSync(SYNC_DELAY_MS);
    return { id: row.id };
  });
}

export function setEnvironmentProjects(
  id: string,
  projects: readonly ProjectLink[]
): Promise<void> {
  return inTurn(async () => {
    const { userId, secretKey } = await prepareWrite();
    const { row, fields, environment } = await openEnvironment(userId, id, secretKey);
    await SealedConnectionStore.update(userId, secretKey, {
      id,
      name: row.name,
      kind: HTTP_CONNECTION_KIND,
      config: fields,
      projectIds: projects.map(project => project.id),
      localOnly: isLocalOnlyEnvironment(environment)
    });
    requestSync(SYNC_DELAY_MS);
  });
}

/** Writes what `change` gives over the stored fields, or nothing when it gives `undefined`. */
function changeStored(
  id: string,
  change: (environment: HttpEnvironment) => Partial<HttpEnvironment> | undefined
): Promise<void> {
  return inTurn(async () => {
    const { userId, secretKey } = await prepareWrite();
    const { row, fields, environment } = await openEnvironment(userId, id, secretKey);
    const changed = change(environment);
    if (!changed) return;
    await SealedConnectionStore.update(userId, secretKey, {
      id,
      name: row.name,
      kind: HTTP_CONNECTION_KIND,
      config: { ...fields, ...changed },
      projectIds: row.projects.map(project => project.id),
      localOnly: isLocalOnlyEnvironment({ ...environment, ...changed })
    });
    requestSync(SYNC_DELAY_MS);
  });
}

/** Lets an environment's secrets go to one more origin. */
export function allowOrigin(id: string, origin: string): Promise<void> {
  return changeStored(id, ({ allowedOrigins }) =>
    allowedOrigins.includes(origin) ? undefined : { allowedOrigins: [...allowedOrigins, origin] }
  );
}

/** Adds secrets under names nothing uses yet, and resolves to those names. Never changes a saved one. */
export async function addSecrets({
  environmentId,
  secrets,
  reservedNames
}: NewSecrets): Promise<string[]> {
  if (secrets.length === 0) return [];
  if (secrets.some(({ value }) => value === '')) throw new Error('Enter a value for the secret.');
  let names: string[] = [];
  await changeStored(environmentId, ({ variables, secrets: saved }) => {
    const taken = [...variables, ...saved].map(({ name }) => name.trim());
    const allocator = new SecretAllocator(['baseUrl', ...reservedNames, ...taken]);
    names = secrets.map(({ name, value }) => allocator.allocate(name, value, true));
    const added = allocator.secrets.map(secret => ({ id: randomUUID(), ...secret }));
    return { secrets: [...saved, ...added] };
  });
  return names;
}

export function removeEnvironment(id: string): Promise<void> {
  return inTurn(async () => {
    const userId = await requireUserId();
    // Rows of every kind share the table: this must not remove a database connection.
    if (!listRows(userId).some(row => row.id === id)) {
      throw new Error('This environment no longer exists.');
    }
    await waitForRotation();
    SealedConnectionStore.remove(userId, id);
    requestSync(SYNC_DELAY_MS);
  });
}
