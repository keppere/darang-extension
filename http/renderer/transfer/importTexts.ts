import type { ImportPreview } from '@ext/http/shared/transfer/import.types';
import { NO_ENVIRONMENT, type ImportForm } from './importPlan';

const counted = (count: number, one: string, many = `${one}s`): string =>
  count === 1 ? `1 ${one}` : `${count} ${many}`;

/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;

/** "A collection with 2 folders, 5 requests and 1 variable." */
export function contentsText({
  kind,
  folderCount,
  requestCount,
  variableCount,
  secrets
}: ImportPreview): string {
  const variables = variableCount > 0 ? [counted(variableCount, 'variable')] : [];
  switch (kind) {
    case 'request':
      return 'One request.';
    case 'environment': {
      const held =
        secrets.length > 0 ? [...variables, counted(secrets.length, 'secret')] : variables;
      return held.length === 0 ? 'An empty environment.' : `An environment with ${listed(held)}.`;
    }
    case 'collection': {
      const folders = folderCount > 0 ? [counted(folderCount, 'folder')] : [];
      const held = [...folders, counted(requestCount, 'request'), ...variables];
      return `A collection with ${listed(held)}. It is saved as a new collection.`;
    }
    default:
      return kind satisfies never;
  }
}

/** What the choice for the secrets comes down to. */
export function secretsEffect(
  { kind, secrets }: ImportPreview,
  { secretsGoTo, typedValues }: ImportForm
): string {
  if (secretsGoTo === NO_ENVIRONMENT) {
    return kind === 'environment'
      ? 'The environment is saved without them. Their values are not kept.'
      : 'Their values are not kept. The places that use them stay as {{name}}, and cannot be sent until an environment has a value for them.';
  }
  const empty = secrets.filter(({ name, hasValue }) => !hasValue && !typedValues[name]).length;
  const sealed = 'They are sealed there and never shown again.';
  if (empty === 0) return sealed;
  const rest =
    empty === 1 ? '1 has no value and is left out.' : `${empty} have no value and are left out.`;
  return empty === secrets.length ? rest : `${sealed} ${rest}`;
}
