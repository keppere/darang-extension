import { CircleCheck } from 'lucide-react';
import { Badge } from '@host/renderer/ui';
import type { ExplainPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import { FlagLabel } from './FlagLabel';
import { isReadable, numberText } from './planText';

/** The numbers and warnings of the whole plan, in one line. */
export function PlanSummary({ plan }: { readonly plan: ExplainPlan }) {
  const { executed, returned, docsExamined, keysExamined, timeMs, flags } = plan;
  const totals = [
    { name: 'Documents examined', value: docsExamined },
    { name: 'Documents returned', value: returned },
    { name: 'Keys examined', value: keysExamined },
    { name: 'Time', value: timeMs, unit: ' ms' }
  ];
  return (
    <section
      data-testid="mongo-explain-summary"
      aria-label="Summary"
      className="border-border-subtle flex shrink-0 flex-wrap items-center gap-x-5 gap-y-1.5 border-b px-3 py-2 text-xs"
    >
      <Badge data-testid="mongo-explain-mode">
        {executed ? 'Ran and measured' : 'Planned, not run'}
      </Badge>
      {executed && (
        <dl data-testid="mongo-explain-totals" className="m-0 flex flex-wrap gap-x-5 gap-y-1">
          {totals.map(({ name, value, unit = '' }) => (
            <div key={name} className="flex items-baseline gap-1.5">
              <dt className="text-text-secondary">{name}</dt>
              <dd className="text-text-primary m-0 text-sm font-semibold tabular-nums">
                {value === undefined ? '–' : `${numberText(value)}${unit}`}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {flags.length > 0 ? (
        <span className="flex flex-wrap gap-1.5" data-testid="mongo-explain-flags">
          {flags.map(flag => (
            <FlagLabel key={flag} flag={flag} />
          ))}
        </span>
      ) : (
        isReadable(plan) &&
        plan.root.stage !== 'EOF' && (
          <span
            className="text-text-primary flex items-center gap-1.5"
            data-testid="mongo-explain-no-flags"
          >
            <CircleCheck size={13} className="text-success shrink-0" aria-hidden="true" />
            No collection scan and no sort in memory
          </span>
        )
      )}
    </section>
  );
}
