import { Pencil } from 'lucide-react';
import { Select } from '@host/renderer/ui';
import { newConnectionOfKind } from '@host/renderer/uiState';
import { editEnvironment } from './environmentMenu';
import { environmentOption } from './environmentOption';
import { useEnvironmentsStore } from './environments.store';

/** No id of an environment. */
const NONE = 'none';
const MISSING = 'missing';
const NEW = 'new';

export interface EnvironmentSelectProps {
  environmentId: string | undefined;
  onChoose: (environmentId: string | undefined) => void;
  /** What choosing no environment means. Left out where one has to be chosen. */
  noneLabel?: string;
  /** Said of a chosen one that is not on this device. */
  missingLabel: string;
  /** Above the box. Without it the box is named "Environment" unseen. */
  label?: string;
  hint?: string;
  placeholder?: string;
  'data-testid'?: string;
}

/** Every box that chooses an environment: each can be edited from its row, and a new one is chosen once it is saved. */
export function EnvironmentSelect({
  environmentId,
  onChoose,
  noneLabel,
  missingLabel,
  label,
  ...props
}: EnvironmentSelectProps) {
  const environments = useEnvironmentsStore(s => s.environments);
  const hasLoaded = useEnvironmentsStore(s => s.hasLoaded);
  const isListed = environments.some(({ id }) => id === environmentId);
  const isMissing = environmentId !== undefined && !isListed;
  const value = isListed
    ? environmentId
    : isMissing
      ? MISSING
      : noneLabel === undefined
        ? ''
        : NONE;
  return (
    <Select
      {...props}
      size="sm"
      label={label}
      aria-label={label === undefined ? 'Environment' : undefined}
      value={value}
      options={[
        ...(isMissing ? [{ value: MISSING, label: hasLoaded ? missingLabel : '…' }] : []),
        ...(noneLabel === undefined ? [] : [{ value: NONE, label: noneLabel }]),
        ...environments.map(environment => ({
          ...environmentOption(environment),
          action: {
            label: `Edit ${environment.name}`,
            icon: <Pencil size={12} />,
            onClick: () => void editEnvironment(environment.id)
          }
        })),
        { value: NEW, label: 'New environment…', isSetApart: true }
      ]}
      onChange={({ target }) => {
        if (target.value === MISSING) return;
        if (target.value === NEW) newConnectionOfKind('http', undefined, onChoose);
        else onChoose(target.value === NONE ? undefined : target.value);
      }}
    />
  );
}
