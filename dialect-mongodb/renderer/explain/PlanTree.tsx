import { ArrowDownUp, Filter, HardDrive, TriangleAlert } from 'lucide-react';
import type {
  ExplainFlag,
  ExplainIndexBounds,
  ExplainNode
} from '@ext/dialect-mongodb/shared/explainPlan';
import { FLAG_TEXTS, numberText, stageHeading, stageNumbers } from './planText';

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

/** The result on top, and below each stage the ones that feed it. */
export function PlanTree({ root, label }: { readonly root: ExplainNode; readonly label: string }) {
  return (
    <ul aria-label={label} data-testid="mongo-explain-tree" className="m-0 list-none p-0">
      <Stage node={root} />
    </ul>
  );
}

function Stage({ node }: { readonly node: ExplainNode }) {
  const { stage, indexName, indexBounds, facts, flags, timeMs, children } = node;
  const { name, meaning } = stageHeading(node);
  const numbers = stageNumbers(node);
  return (
    <li>
      <div
        data-testid="mongo-explain-stage"
        data-stage={stage}
        className="bg-bg-surface border-border mb-2 flex flex-col gap-1 rounded-md border px-3 py-2 text-xs"
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-text-primary font-mono text-sm font-semibold">{name}</span>
          {meaning && <span className="text-text-secondary">{meaning}</span>}
          {flags.map(flag => (
            <FlagLabel key={flag} flag={flag} />
          ))}
          {timeMs !== undefined && (
            <span className="text-text-secondary ml-auto whitespace-nowrap">
              {numberText(timeMs)} ms{children.length > 0 && ' with the stages below'}
            </span>
          )}
        </div>
        {numbers && <p className="text-text-primary m-0 first-letter:uppercase">{numbers}</p>}
        {indexName !== undefined && (
          <p className="text-text-primary m-0" data-testid="mongo-explain-index">
            Index <span className="font-mono wrap-anywhere">{indexName}</span>
          </p>
        )}
        {indexBounds.length > 0 && <Bounds bounds={indexBounds} />}
        {facts.length > 0 && (
          <dl className="text-text-secondary m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
            {facts.map((fact, at) => (
              <div key={at} className="contents">
                <dt>{fact.name}</dt>
                <dd className="m-0 line-clamp-3 font-mono wrap-anywhere" title={fact.text}>
                  {fact.text}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {children.length > 0 && (
        <ul className="border-border m-0 ml-3 list-none border-l pl-4">
          {children.map((child, at) => (
            <Stage key={at} node={child} />
          ))}
        </ul>
      )}
    </li>
  );
}

const MAX_RANGES = 5;

function Bounds({ bounds }: { readonly bounds: readonly ExplainIndexBounds[] }) {
  return (
    <dl
      data-testid="mongo-explain-bounds"
      aria-label="Part of the index that is read"
      className="text-text-secondary m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5"
    >
      {bounds.map(({ field, ranges }, at) => (
        <div key={at} className="contents">
          <dt className="font-mono">{field}</dt>
          <dd className="m-0 font-mono wrap-anywhere">
            {ranges.slice(0, MAX_RANGES).join(' or ')}
            {ranges.length > MAX_RANGES && ` and ${numberText(ranges.length - MAX_RANGES)} more`}
          </dd>
        </div>
      ))}
    </dl>
  );
}
