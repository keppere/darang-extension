import { Select, VirtualTree } from '@host/renderer/ui';
import type { MockPlanEntry } from '@ext/http/shared/mock/mockPlan';
import { MethodLabel } from '../collections/MethodLabel';
import { statusColor } from '../response/replyTexts';

const ROW_PX = 32;

interface MockRoutesProps {
  plan: readonly MockPlanEntry[];
  isVisible: boolean;
  onChoose: (requestId: string, exampleId: string) => void;
}

function RouteAnswer({
  entry: { item, route, hasOnlyOtherStatuses },
  onChoose
}: Pick<MockRoutesProps, 'onChoose'> & { entry: MockPlanEntry }) {
  if (!route) {
    return (
      <span className="text-text-muted">
        {hasOnlyOtherStatuses
          ? 'Not served: no example has a status from 200 to 599'
          : 'Not served: no example'}
      </span>
    );
  }
  const { examples, exampleId } = route;
  const chosen = examples.find(({ id }) => id === exampleId) ?? examples[0];
  const isCut = item.examples?.find(({ id }) => id === chosen.id)?.isCut;
  return (
    <>
      {isCut && (
        <span
          className="text-status-warning"
          title="Only the start of the body was kept when this example was saved."
        >
          Body is cut
        </span>
      )}
      <span className={`font-semibold ${statusColor(chosen.status)}`}>{chosen.status}</span>
      {examples.length === 1 ? (
        <span className="text-text-secondary w-48 truncate px-2" title={chosen.name}>
          {chosen.name}
        </span>
      ) : (
        <div className="w-48">
          <Select
            size="sm"
            aria-label={`Example for ${item.name}`}
            value={chosen.id}
            options={examples.map(({ id, name, status }) => ({
              value: id,
              label: `${name} (${status})`
            }))}
            onChange={event => onChoose(item.id, event.target.value)}
          />
        </div>
      )}
    </>
  );
}

/** Every request of the collection, with the example it is answered with or why it is not answered. */
export function MockRoutes({ plan, isVisible, onChoose }: MockRoutesProps) {
  return (
    <VirtualTree
      rows={[...plan]}
      getRowId={({ item }) => item.id}
      estimateRowSize={() => ROW_PX}
      isVisible={isVisible}
      className="min-h-0 flex-1 overflow-y-auto py-1"
      renderRow={entry => (
        <div className="flex h-8 items-center gap-2 px-3 text-xs" data-testid="http-mock-route">
          <MethodLabel method={entry.item.request.method} />
          <span className="text-text-primary max-w-[40%] shrink-0 truncate">{entry.item.name}</span>
          <span className="text-text-muted min-w-0 flex-1 truncate font-mono">
            {entry.route?.path}
          </span>
          <div className="flex shrink-0 items-center gap-2">
            <RouteAnswer entry={entry} onChoose={onChoose} />
          </div>
        </div>
      )}
    />
  );
}
