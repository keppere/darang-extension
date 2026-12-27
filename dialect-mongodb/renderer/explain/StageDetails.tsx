import type { ExplainIndexBounds, ExplainNode } from '@ext/dialect-mongodb/shared/explainPlan';
import { DetailList } from '../table/DetailList';
import { FlagLabel } from './FlagLabel';
import { FLAG_TEXTS, numberText, stageHeading, stageNumbers } from './planText';

const MAX_RANGES = 20;

/** All that the server says about one stage. */
export function StageDetails({ node }: { readonly node: ExplainNode }) {
  const { indexName, indexBounds, facts, flags, timeMs, children } = node;
  const numbers = stageNumbers(node);
  return (
    <div data-testid="mongo-explain-stage-details" className="min-h-0 flex-1 overflow-y-auto">
      <DetailList
        details={[
          { label: 'What it does', value: stageHeading(node).meaning },
          ...flags.map(flag => ({
            label: 'Look at this',
            value: (
              <span className="flex flex-col items-start gap-1">
                <FlagLabel flag={flag} />
                {FLAG_TEXTS[flag].meaning}
              </span>
            )
          })),
          { label: 'Counted', value: numbers },
          {
            label: 'Time',
            value:
              timeMs !== undefined &&
              `${numberText(timeMs)} ms${children.length > 0 ? ' with the stages below' : ''}`
          },
          { label: 'Index', value: indexName && <code className="font-mono">{indexName}</code> },
          {
            label: 'Part of the index that is read',
            value: indexBounds.length > 0 && <Bounds bounds={indexBounds} />
          },
          ...facts.map(({ name, text }) => ({
            label: name,
            value: <code className="font-mono">{text}</code>
          }))
        ]}
      />
    </div>
  );
}

function Bounds({ bounds }: { readonly bounds: readonly ExplainIndexBounds[] }) {
  return (
    <ul
      data-testid="mongo-explain-bounds"
      className="m-0 flex list-none flex-col gap-1 p-0 font-mono"
    >
      {bounds.map(({ field, ranges }, at) => (
        <li key={at}>
          {field}: {ranges.slice(0, MAX_RANGES).join(' or ')}
          {ranges.length > MAX_RANGES && ` and ${numberText(ranges.length - MAX_RANGES)} more`}
        </li>
      ))}
    </ul>
  );
}
