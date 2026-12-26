import { missingEnvironmentText, type ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { useIsMissing, sourceText } from '../collections/itemEnvironments';
import { useEnvironmentsStore } from '../environments.store';

/** Under the URL, where a request does not use the environment of its collection as it is. */
export function EnvironmentNote({ chosen }: { chosen: ItemEnvironment }) {
  const { environmentId, source, values = [] } = chosen;
  const isMissing = useIsMissing(environmentId);
  const name = useEnvironmentsStore(s => s.environments.find(e => e.id === environmentId)?.name);
  if (isMissing && source.kind !== 'outer') {
    return (
      <p role="note" className="text-error px-1.5 text-xs" data-testid="http-environment-missing">
        {missingEnvironmentText(source)}
      </p>
    );
  }
  const customised = values.filter(value => value.enabled !== false && value.name.trim() !== '');
  if (source.kind === 'outer' && customised.length === 0) return null;
  return (
    <p className="text-text-muted truncate px-1.5 text-xs" data-testid="http-environment-note">
      {source.kind !== 'outer' && name !== undefined && (
        <>
          Uses <span className="font-semibold">{name}</span>, as {sourceText(source)} says.{' '}
        </>
      )}
      {customised.length > 0 && (
        <>
          Own values:{' '}
          <span className="font-mono">
            {customised.map(value => `{{${value.name.trim()}}}`).join(', ')}
          </span>
        </>
      )}
    </p>
  );
}
