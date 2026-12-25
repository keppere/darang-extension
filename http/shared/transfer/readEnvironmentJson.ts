import { isRecord } from '@shared/utils/guards';
import type { HttpVariable } from '@ext/http/shared/collection.types';
import type { SecretValue } from '@ext/http/shared/environment';
import { MAX_IMPORT_ITEMS, parseBoundedJson } from './bounds';
import type { EnvironmentImportResult, ImportNote } from './importResult';

const readText = (value: unknown): string => {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
};

function allocateSecretName(
  desired: string,
  value: string,
  byName: Map<string, string>
): string | undefined {
  const base = desired.trim() || 'secret';
  if (byName.get(base) === value) return undefined;
  let candidate = base;
  let suffix = 2;
  while (byName.has(candidate) && byName.get(candidate) !== value) {
    candidate = `${base}_${suffix}`;
    suffix++;
  }
  if (byName.get(candidate) === value) return undefined;
  byName.set(candidate, value);
  return candidate;
}

/** Reads an environment JSON file (`name`, `values`) into Darang variables and secrets. */
export function readEnvironmentJson(text: unknown): EnvironmentImportResult {
  const parsed = parseBoundedJson(text);
  if (!parsed.ok) return parsed;
  const root = parsed.value;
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
  const secretsByName = new Map<string, string>();
  let disabledSecretsSkipped = 0;
  let nextId = 1;

  for (const entry of root.values) {
    if (!isRecord(entry)) continue;
    const key = readText(entry.key ?? entry.name);
    const value = readText(entry.value);
    const isDisabled = entry.enabled === false;
    const isSecret = entry.type === 'secret';

    if (isSecret) {
      if (isDisabled) {
        disabledSecretsSkipped++;
        continue;
      }
      const secretName = allocateSecretName(key, value, secretsByName);
      if (secretName !== undefined) secrets.push({ name: secretName, value });
      continue;
    }

    const description =
      typeof entry.description === 'string' && entry.description !== ''
        ? entry.description
        : undefined;
    variables.push({
      id: `var_${nextId++}`,
      name: key,
      value,
      ...(isDisabled ? { enabled: false } : {}),
      ...(description !== undefined ? { description } : {})
    });
  }

  const notes: ImportNote[] = [];
  if (disabledSecretsSkipped > 0) {
    notes.push({ kind: 'disabled-secrets-skipped', count: disabledSecretsSkipped });
  }
  return { ok: true, environment: { name, variables }, secrets, notes };
}
