import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { editEnvironment } from '../environmentMenu';
import type { OfferedVariables } from './VariableInput';

/** Where a list of variables leads, and what it says when it has none. */
export function wayToVariables(
  environment: Pick<HttpEnvironmentSummary, 'id'> | undefined,
  /** Goes to where one is chosen. Left out where that is in sight. */
  onChoose?: () => void
): Pick<OfferedVariables, 'emptyNote' | 'action'> {
  if (environment) {
    return {
      emptyNote: 'There are no secrets and no variables yet.',
      action: {
        label: 'Edit environment…',
        onClick: () => void editEnvironment(environment.id)
      }
    };
  }
  return {
    emptyNote: 'Choose an environment to use its secrets and variables.',
    action: onChoose && { label: 'Choose an environment', onClick: onChoose }
  };
}
