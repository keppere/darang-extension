import type { HttpVariable } from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { hasLiteralText, parseTemplate } from '@ext/http/shared/variables';
import { isCredentialName } from './credentialNames';
import type { ImportNote, OpenApiEnvironment } from './importResult';
import { replaceLiteralStretches, SecretAllocator, secretRef } from './secretAllocator';
import { safeDecodePercent } from './textHelpers';

const URL_USERINFO = /^([^/?#\\]*:\/\/)([^/?#\\]+)@([\s\S]*)$/;

export interface BuildNotesInput {
  movedSecretsCount: number;
  credentialsInBody: number;
  remoteRefs: number;
  relativeServers: number;
  serversSkipped: number;
  serverOverrides: number;
  cookieParams: number;
  skippedParams: number;
  bodiesLeftEmpty: number;
  unsupportedSchemes: ReadonlyMap<string, number>;
  droppedSchemes: ReadonlyMap<string, number>;
}

function collectTemplateVarNames(text: string, target: Set<string>): void {
  for (const part of parseTemplate(text)) {
    if (part.kind === 'variable') target.add(part.name);
  }
}

/** Moves literal credentials out of imported environment base URLs and variables. */
export function moveEnvironmentSecrets(
  environments: readonly OpenApiEnvironment[],
  reservedNames: Iterable<string>
): { environments: OpenApiEnvironment[]; movedSecrets: SecretValue[] } {
  const allocator = new SecretAllocator(reservedNames);
  const cleaned = environments.map(env => {
    let baseUrl = env.baseUrl;
    const userinfoVarNames = new Set<string>();
    const match = URL_USERINFO.exec(baseUrl);
    if (match) {
      const [, prefix, userinfo, rest] = match;
      collectTemplateVarNames(userinfo, userinfoVarNames);
      const colon = userinfo.indexOf(':');
      if (colon !== -1) {
        const user = userinfo.slice(0, colon);
        const pass = userinfo.slice(colon + 1);
        if (hasLiteralText(pass)) {
          const replaced = replaceLiteralStretches(
            pass,
            'urlPassword',
            allocator,
            safeDecodePercent
          );
          baseUrl = `${prefix}${user}:${replaced}@${rest}`;
        }
      } else if (hasLiteralText(userinfo)) {
        const replaced = replaceLiteralStretches(
          userinfo,
          'urlToken',
          allocator,
          safeDecodePercent
        );
        baseUrl = `${prefix}${replaced}@${rest}`;
      }
    }

    const keptVars: HttpVariable[] = [];
    for (const variable of env.variables) {
      const isUserinfoVar = userinfoVarNames.has(variable.name.trim());
      if (
        (isUserinfoVar || isCredentialName(variable.name, variable.value)) &&
        hasLiteralText(variable.value)
      ) {
        const allocated = allocator.allocate(variable.name, variable.value, true);
        if (allocated !== variable.name.trim()) {
          keptVars.push({ ...variable, value: secretRef(allocated) });
        }
        continue;
      }
      keptVars.push(variable);
    }
    return { ...env, baseUrl, variables: keptVars };
  });
  return { environments: cleaned, movedSecrets: allocator.secrets };
}

/** Builds structured import notes for an OpenAPI import result. */
export function buildOpenApiNotes(input: BuildNotesInput): ImportNote[] {
  const notes: ImportNote[] = [];
  if (input.movedSecretsCount > 0) {
    notes.push({ kind: 'secrets-moved', count: input.movedSecretsCount });
  }
  if (input.credentialsInBody > 0) {
    notes.push({ kind: 'credentials-in-body', count: input.credentialsInBody });
  }
  if (input.remoteRefs > 0) notes.push({ kind: 'remote-reference', count: input.remoteRefs });
  if (input.relativeServers > 0) {
    notes.push({ kind: 'relative-server-url', count: input.relativeServers });
  }
  if (input.serversSkipped > 0) {
    notes.push({ kind: 'servers-skipped', count: input.serversSkipped });
  }
  if (input.serverOverrides > 0) {
    notes.push({ kind: 'server-override', count: input.serverOverrides });
  }
  if (input.cookieParams > 0) notes.push({ kind: 'cookie-parameter', count: input.cookieParams });
  if (input.skippedParams > 0) {
    notes.push({ kind: 'parameters-skipped', count: input.skippedParams });
  }
  if (input.bodiesLeftEmpty > 0) {
    notes.push({ kind: 'bodies-left-empty', count: input.bodiesLeftEmpty });
  }
  for (const [name, count] of input.unsupportedSchemes) {
    notes.push(
      count > 1
        ? { kind: 'unsupported-security-scheme', name, count }
        : { kind: 'unsupported-security-scheme', name }
    );
  }
  for (const [name, count] of input.droppedSchemes) {
    notes.push(
      count > 1
        ? { kind: 'security-scheme-dropped', name, count }
        : { kind: 'security-scheme-dropped', name }
    );
  }
  return notes;
}
