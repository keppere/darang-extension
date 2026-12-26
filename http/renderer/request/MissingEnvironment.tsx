import { missingEnvironmentText, type ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { useIsMissing } from '../collections/itemEnvironments';

/** Under the URL, when the environment that the request or its folder names is not on this device. */
export function MissingEnvironment({
  chosen: { environmentId, source }
}: {
  chosen: ItemEnvironment;
}) {
  const isMissing = useIsMissing(environmentId);
  if (!isMissing || source.kind === 'outer') return null;
  return (
    <p role="note" className="text-error px-1.5 text-xs" data-testid="http-environment-missing">
      {missingEnvironmentText(source)}
    </p>
  );
}
