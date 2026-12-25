import { useState } from 'react';
import { ChevronDown, ChevronRight, CircleCheck } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import type { ExplainPlan, ExplainRejectedPlan } from '@ext/dialect-mongodb/shared/explainPlan';
import { PlanSection } from './PlanSection';
import { FlagLabel, PlanTree } from './PlanTree';
import { amountText, FLAG_TEXTS, isReadable, numberText } from './planText';

/** The numbers and warnings of the whole plan. */
export function PlanSummary({ plan }: { readonly plan: ExplainPlan }) {
  const { executed, returned, docsExamined, keysExamined, timeMs, flags } = plan;
  const totals = [
    { name: 'Documents examined', value: docsExamined },
    { name: 'Documents returned', value: returned },
    { name: 'Keys examined', value: keysExamined },
    { name: 'Time', value: timeMs, unit: ' ms' }
  ];
  return (
    <PlanSection testId="mongo-explain-summary" title="Summary">
      {executed ? (
        <dl data-testid="mongo-explain-totals" className="m-0 flex flex-wrap gap-x-8 gap-y-2">
          {totals.map(({ name, value, unit = '' }) => (
            <div key={name} className="flex flex-col-reverse">
              <dt className="text-text-secondary">{name}</dt>
              <dd className="text-text-primary m-0 text-lg font-semibold tabular-nums">
                {value === undefined ? '–' : `${numberText(value)}${unit}`}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-text-secondary m-0">
          This is how the server would run the query. It did not run, so nothing was counted.
        </p>
      )}
      {flags.length > 0 ? (
        <ul className="m-0 flex list-none flex-col gap-1.5 p-0" data-testid="mongo-explain-flags">
          {flags.map(flag => (
            <li key={flag} className="flex flex-wrap items-center gap-2">
              <FlagLabel flag={flag} />
              <span className="text-text-secondary">{FLAG_TEXTS[flag].meaning}</span>
            </li>
          ))}
        </ul>
      ) : (
        isReadable(plan) &&
        plan.root.stage !== 'EOF' && (
          <p
            className="text-text-primary m-0 flex items-center gap-1.5"
            data-testid="mongo-explain-no-flags"
          >
            <CircleCheck size={13} className="text-success shrink-0" aria-hidden="true" />
            No collection scan and no sort in memory
          </p>
        )
      )}
    </PlanSection>
  );
}

export function PlanStages({ plan }: { readonly plan: ExplainPlan }) {
  return (
    <PlanSection testId="mongo-explain-plan" title="Stages">
      <p className="text-text-secondary m-0">
        The result is on top. Each stage gets its documents from the ones below it.
      </p>
      <PlanTree root={plan.root} label="Stages of the plan" />
      {plan.rejectedPlans.length > 0 && <RejectedPlans plans={plan.rejectedPlans} />}
    </PlanSection>
  );
}

function RejectedPlans({ plans }: { readonly plans: readonly ExplainRejectedPlan[] }) {
  const [isOpen, setIsOpen] = useState(false);
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  return (
    <div data-testid="mongo-explain-rejected" className="flex flex-col items-start gap-2">
      <Button
        variant="ghost"
        size="sm"
        data-testid="mongo-explain-rejected-toggle"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
      >
        <Chevron size={13} aria-hidden="true" />
        {amountText(plans.length, 'plan')} the server rejected
      </Button>
      {isOpen &&
        plans.map(({ shard, plan }, at) => {
          const title = `Rejected plan ${at + 1}${shard ? ` on shard ${shard}` : ''}`;
          return (
            <div key={at} className="w-full" data-testid="mongo-explain-rejected-plan">
              <p className="text-text-secondary m-0 mb-1">{title}</p>
              <PlanTree root={plan} label={title} />
            </div>
          );
        })}
    </div>
  );
}
