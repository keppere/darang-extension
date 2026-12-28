import { ArrowDownUp, Filter, HardDrive, TriangleAlert } from 'lucide-react';
import type { ExplainFlag } from '@ext/dialect-mongodb/shared/explainPlan';
import { FLAG_TEXTS } from './planText';

const FLAG_ICONS = {
  collectionScan: TriangleAlert,
  inMemorySort: ArrowDownUp,
  sortSpilledToDisk: HardDrive,
  examinesManyDocuments: Filter
} as const satisfies Record<ExplainFlag, unknown>;

/** In words and with an icon of its own shape, so that nothing depends on the colour. */
export function FlagLabel({ flag }: { readonly flag: ExplainFlag }) {
  const Icon = FLAG_ICONS[flag];
  const { name, meaning } = FLAG_TEXTS[flag];
  return (
    <span
      data-testid="mongo-explain-flag"
      data-flag={flag}
      title={meaning}
      className="bg-warning-subtle text-text-primary inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 text-xs font-medium whitespace-nowrap"
    >
      <Icon size={12} className="text-warning shrink-0" aria-hidden="true" />
      {name}
    </span>
  );
}
