import { randomUUID } from 'node:crypto';
import type { HttpEnvironment } from '../shared/environment';
import { DEFAULT_NETWORK, type SecretValue } from '../shared/environment';
import type { HttpEnvironmentChange, NewSecrets } from '../shared/environmentSummary';
import { networkFormOf } from '../shared/networkForm';
import { allowedOriginsOf } from '../shared/origins';
import {
  writeCurlWithValues,
  curlNotes,
  type CopiedCurl,
  type CopyCurlRequest
} from '../shared/transfer/curlWithValues';
import { environmentToSave } from '../shared/transfer/environmentToSave';
import type {
  ImportPreview,
  SecretsTarget,
  StoredSecrets,
  StoreSecretsRequest
} from '../shared/transfer/import.types';
import { SecretAllocator } from '../shared/transfer/secretAllocator';
import { fillProblemText } from '../shared/fillProblemText';
import { valueProblems } from '../shared/valueRules';
import { createVariableScope, renameReferences } from '../shared/variables';
import type { CapturedValues } from './capturedValues';
import type { DraftSecrets } from './engine/protocol';
import type { EngineClient } from './engineClient';
import { effectiveAuth } from './signIn';

export interface TransferDeps {
  engine: Pick<EngineClient, 'call'>;
  saveEnvironment(change: HttpEnvironmentChange): Promise<{ id: string }>;
  addSecrets(secrets: NewSecrets): Promise<string[]>;
  openEnvironment(id: string): Promise<HttpEnvironment>;
  copyText(text: string): void;
  captured: Pick<CapturedValues, 'valuesOf'>;
}

type NewEnvironment = SecretsTarget & { kind: 'new-environment' };

/** Imports and exports. The files are read and written in the engine's process; what is secret goes from there to the store. */
export function createTransfers({
  engine,
  saveEnvironment,
  addSecrets,
  openEnvironment,
  copyText,
  captured
}: TransferDeps) {
  /** The environment and its secrets are one write: there is never one without the other. */
  async function storeInNew(
    target: NewEnvironment,
    { environment, servers, reservedNames }: DraftSecrets,
    secrets: readonly SecretValue[]
  ): Promise<StoredSecrets> {
    const start = environment ?? servers[target.serverIndex ?? 0];
    const variables = start?.variables ?? [];
    let stored = secrets;
    let names = secrets.map(({ name }) => name);
    // An environment is imported for its names, and nothing here could follow another one.
    if (!environment) {
      const allocator = new SecretAllocator([
        'baseUrl',
        ...reservedNames,
        ...variables.map(({ name }) => name.trim())
      ]);
      names = secrets.map(({ name, value }) => allocator.allocate(name, value, true));
      stored = allocator.secrets;
    }
    const given = new Map(secrets.map(({ name }, index) => [name, names[index]]));
    const saved = environmentToSave({
      baseUrl: environment
        ? undefined
        : renameReferences(servers[target.serverIndex ?? 0]?.baseUrl ?? '', given),
      variables: variables.map(variable => ({
        ...variable,
        value: renameReferences(variable.value, given)
      })),
      secrets: stored
    });
    const { id } = await saveEnvironment({
      name: target.name,
      environment: 'development',
      projects: target.projects,
      baseUrl: saved.baseUrl,
      variables: saved.variables,
      allowedOrigins: [],
      asksBeforeChanges: true,
      secrets: saved.secrets.map(secret => ({ id: randomUUID(), ...secret })),
      removedSecretIds: [],
      network: networkFormOf(DEFAULT_NETWORK)
    });
    return {
      environmentId: id,
      secretCount: saved.secrets.length,
      names: secrets.flatMap(({ name }, index) => {
        const given = names[index].trim();
        return saved.secrets.some(kept => kept.name === given) ? [[name, given]] : [];
      })
    };
  }

  return {
    read: (text: string): Promise<ImportPreview> =>
      engine.call('import-read', { importId: randomUUID(), source: { kind: 'text', text } }),

    readFile: (path: string): Promise<ImportPreview> =>
      engine.call('import-read', { importId: randomUUID(), source: { kind: 'file', path } }),

    async store({
      importId,
      target,
      includesSecrets,
      typedValues,
      reservedNames
    }: StoreSecretsRequest): Promise<StoredSecrets> {
      const draft = await engine.call('import-secrets', { importId });
      const typed = new Map(Object.entries(typedValues));
      const all = draft.secrets.map(({ name, value }) => ({
        name,
        value: value || (typed.get(name) ?? '')
      }));
      const secrets = includesSecrets ? all.filter(({ value }) => value !== '') : [];
      // References to a secret that is left out stay as they are, and must not come to mean another one.
      const leftOut = all.filter(secret => !secrets.includes(secret)).map(({ name }) => name);
      const reserved = [...draft.reservedNames, ...reservedNames, ...leftOut];
      if (target.kind === 'new-environment') {
        return storeInNew(target, { ...draft, reservedNames: reserved }, secrets);
      }
      const { environmentId } = target;
      if (secrets.length === 0) return { environmentId, secretCount: 0, names: [] };
      const given = await addSecrets({ environmentId, secrets, reservedNames: reserved });
      if (given.length !== secrets.length) {
        throw new Error('The names of the stored secrets do not match those of the import.');
      }
      return {
        environmentId,
        secretCount: new Set(given).size,
        names: secrets.map(({ name }, index) => [name, given[index]])
      };
    },

    async copyCurl({
      environmentId,
      request,
      collectionVariables,
      values
    }: CopyCurlRequest): Promise<CopiedCurl> {
      const environment = environmentId ? await openEnvironment(environmentId) : undefined;
      const [wrong] = valueProblems(values, environment);
      if (wrong) return { ok: false, message: fillProblemText(wrong) };
      const scope = createVariableScope({
        values,
        captured: environmentId ? captured.valuesOf(environmentId) : undefined,
        environment,
        collection: { variables: collectionVariables }
      });
      const auth = effectiveAuth(request.auth, environment);
      const result = writeCurlWithValues(
        { ...request, auth },
        scope,
        environment && allowedOriginsOf(environment)
      );
      if (!result.ok) return result;
      copyText(result.command);
      return { ok: true, notes: curlNotes(result.notes) };
    }
  };
}
