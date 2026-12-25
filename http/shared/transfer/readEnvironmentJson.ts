import { isRecord } from '@shared/utils/guards';
import type { HttpVariable } from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { hasLiteralText } from '@ext/http/shared/variables';
import { MAX_IMPORT_ITEMS, parseBoundedJson } from './bounds';
import { isCredentialName } from './credentialNames';
import type { EnvironmentImportResult, ImportNote } from './importResult';
import { sanitizeDirectName } from './secretAllocator';
import { readDescription, readScalarText } from './textHelpers';

interface EnvSecretAllocator {
  byName: Map<string, string>;
  byBaseAndValue: Map<string, Map<string, string>>;
  nextSuffix: Map<string, number>;
}

function allocateEnvSecret(
  desired: string,
  value: string,
  state: EnvSecretAllocator
): { name: string; renamedFrom?: string } | undefined {
  const base = sanitizeDirectName(desired);
  let valueMap = state.byBaseAndValue.get(base);
  if (valueMap?.has(value)) return undefined;

  let candidate = base;
  if (state.byName.has(candidate) && state.byName.get(candidate) !== value) {
    let suffix = state.nextSuffix.get(base) ?? 2;
    candidate = `${base}_${suffix}`;
    while (state.byName.has(candidate) && state.byName.get(candidate) !== value) {
      suffix++;
      candidate = `${base}_${suffix}`;
    }
    state.nextSuffix.set(base, suffix + 1);
  }
  if (state.byName.get(candidate) === value) return undefined;

  state.byName.set(candidate, value);
  if (!valueMap) {
    valueMap = new Map();
    state.byBaseAndValue.set(base, valueMap);
  }
  valueMap.set(value, candidate);
  return candidate === base ? { name: candidate } : { name: candidate, renamedFrom: base };
}

/** Reads an environment JSON file (`name`, `values`) into Darang variables and secrets. */
export function readEnvironmentJson(text: unknown): EnvironmentImportResult {
  const parsed = parseBoundedJson(text);
  return parsed.ok ? readEnvironmentRoot(parsed.value) : parsed;
}

/** The same, for a text that was parsed already: one of 20 MB takes a while. */
export function readEnvironmentRoot(root: unknown): EnvironmentImportResult {
  if (!isRecord(root) || !Array.isArray(root.values)) {
    return { ok: false, message: 'The JSON is not an environment document.' };
  }
  if (root.values.length > MAX_IMPORT_ITEMS) {
    return { ok: false, message: 'The environment exceeds the 20,000 item limit.' };
  }

  const name =
    typeof root.name === 'string' && root.name.trim() !== ''
      ? root.name.trim()
      : 'Imported environment';
  const variables: HttpVariable[] = [];
  const secrets: SecretValue[] = [];
  const notes: ImportNote[] = [];
  const allocator: EnvSecretAllocator = {
    byName: new Map(),
    byBaseAndValue: new Map(),
    nextSuffix: new Map()
  };
  let disabledSecretsSkipped = 0;
  let nextId = 1;

  for (const entry of root.values) {
    if (!isRecord(entry)) continue;
    const key = readScalarText(entry.key ?? entry.name);
    const value = readScalarText(entry.value);
    const isDisabled = entry.enabled === false;
    const isSecret =
      entry.type === 'secret' || (isCredentialName(key, value) && hasLiteralText(value));

    if (isSecret) {
      if (isDisabled) {
        disabledSecretsSkipped++;
        continue;
      }
      const allocated = allocateEnvSecret(key, value, allocator);
      if (allocated) {
        secrets.push({ name: allocated.name, value });
        if (allocated.renamedFrom !== undefined) {
          notes.push({ kind: 'secret-renamed', from: allocated.renamedFrom, to: allocated.name });
        }
      }
      continue;
    }

    const description = readDescription(entry.description);
    variables.push({
      id: `var_${nextId++}`,
      name: key,
      value,
      ...(isDisabled ? { enabled: false } : {}),
      ...(description !== undefined ? { description } : {})
    });
  }

  if (disabledSecretsSkipped > 0) {
    notes.push({ kind: 'disabled-secrets-skipped', count: disabledSecretsSkipped });
  }
  return { ok: true, environment: { name, variables }, secrets, notes };
}
