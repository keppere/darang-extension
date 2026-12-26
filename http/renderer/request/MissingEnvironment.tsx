import { missingInCollectionText, type ItemEnvironment } from '@ext/http/shared/itemEnvironment';
import { useIsMissing } from '../collections/itemEnvironments';

/** Under the URL, when the environment that the request, its folder or the collection names is not on this device. */
export function MissingEnvironment({
  chosen: { environmentId, source }
}: {
  chosen: ItemEnvironment;
}) {
  const isMissing = useIsMissing(environmentId);
  if (!isMissing) return null;
  return (
    <p role="note" className="text-error px-1.5 text-xs" data-testid="http-environment-missing">
      {missingInCollectionText(source)}
    </p>
  );
}
