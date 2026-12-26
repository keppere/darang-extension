import type { HttpEnvironmentSummary } from '@ext/http/shared/environmentSummary';
import { EnvironmentIcon } from './icons';

/** An environment in a list to choose from. */
export const environmentOption = ({
  id,
  name,
  environment = 'development'
}: HttpEnvironmentSummary) => ({
  value: id,
  label: name,
  icon: <EnvironmentIcon size={14} stage={environment} />
});
