import { formatBytesKB } from '@host/renderer/platform';
import { LogoLoader } from '@host/renderer/ui';
import {
  isUnusedIndex,
  type CollectionSize,
  type DatabaseTotals,
  type IndexUse,
  type MongoDatabaseInsights
} from '@ext/dialect-mongodb/shared/insightsOps';
import type { CutList, TopologyPart } from '@ext/dialect-mongodb/shared/topologyOps';
import {
  CELL_CLASS,
  countText,
  DataTable,
  LongName,
  ROW_CLASS,
  Section,
  StateLabel,
  timeText,
  UNKNOWN
} from '../topology/topologyParts';
import { Figure, Figures } from './insightsParts';
import type { PolledRead } from './usePolledRead';

const problemOf = (part: TopologyPart<unknown>) =>
  part.kind === 'refused' ? part.problem : undefined;

export function DatabaseSections({
  database,
  reading: { value, readAtMs, error, isLoading }
}: {
  readonly database: string;
  readonly reading: PolledRead<MongoDatabaseInsights>;
}) {
  if (!value) {
    return (
      <Section testId="mongo-insights-database" title={`Database ${database}`}>
        {error && !isLoading ? (
          <p role="alert" className="text-error m-0 text-xs">
            {error}
          </p>
        ) : (
          <div className="flex items-center gap-2" data-testid="mongo-insights-database-loading">
            <LogoLoader size="sm" />
            <span className="text-text-secondary text-xs">Measuring the collections…</span>
          </div>
        )}
      </Section>
    );
  }
  const { totals, collections, indexes, kind } = value;
  const readAt = readAtMs === undefined ? '' : `Read at ${new Date(readAtMs).toLocaleTimeString()}`;
  return (
    <>
      <Section
        testId="mongo-insights-database"
        title={`Database ${database}`}
        note={readAt && `${readAt}, and again with Refresh`}
        problem={problemOf(totals)}
      >
        {error && (
          <p role="alert" className="text-error m-0 text-xs">
            {error} This was read before.
          </p>
        )}
        {totals.kind === 'read' && <Totals totals={totals.value} />}
      </Section>
      <Section
        testId="mongo-insights-collections"
        title="Collections"
        note={collections.kind === 'read' && collectionsNote(collections.value)}
        problem={problemOf(collections)}
      >
        {collections.kind === 'read' && <Collections sizes={collections.value.items} />}
      </Section>
      <Section
        testId="mongo-insights-indexes"
        title="Index use"
        note={indexes.kind === 'read' && indexesNote(indexes.value)}
        problem={problemOf(indexes)}
      >
        {indexes.kind === 'read' && (
          <Indexes
            uses={indexes.value}
            sizes={collections.kind === 'read' ? collections.value.items : []}
            kind={kind}
          />
        )}
      </Section>
    </>
  );
}

const counted = (count: number, one: string, many = `${one}s`) =>
  `${countText(count)} ${count === 1 ? one : many}`;

function Totals({ totals }: { readonly totals: DatabaseTotals }) {
  const { collections, views, documents, dataBytes, storageBytes, indexes, indexBytes } = totals;
  return (
    <Figures>
      <Figure
        testId="mongo-insights-documents"
        label="Documents"
        value={countText(documents)}
        note={`in ${counted(collections, 'collection')}${views > 0 ? `, and ${counted(views, 'view')}` : ''}`}
      />
      <Figure
        testId="mongo-insights-data"
        label="Data"
        value={formatBytesKB(dataBytes)}
        note="before compression"
      />
      <Figure
        testId="mongo-insights-storage"
        label="On disk"
        value={formatBytesKB(storageBytes)}
        note="without the indexes"
      />
      <Figure
        testId="mongo-insights-index-size"
        label="Indexes on disk"
        value={formatBytesKB(indexBytes)}
        note={counted(indexes, 'index', 'indexes')}
      />
    </Figures>
  );
}

const collectionsNote = ({ items, total }: CutList<CollectionSize>) =>
  items.length < total
    ? `The first ${countText(items.length)} of ${countText(total)} by name, the largest first`
    : 'The largest first';

const NUMBER_CELL = `${CELL_CLASS} whitespace-nowrap tabular-nums`;

function Collections({ sizes }: { readonly sizes: readonly CollectionSize[] }) {
  if (sizes.length === 0) {
    return <p className="text-text-secondary m-0 text-xs">This database has no collections.</p>;
  }
  const largestFirst = [...sizes].sort(
    (a, b) => b.storageBytes + b.indexBytes - a.storageBytes - a.indexBytes
  );
  return (
    <DataTable headings={['Collection', 'Documents', 'Data', 'On disk', 'Indexes on disk']}>
      {largestFirst.map(({ collection, documents, dataBytes, storageBytes, indexBytes }) => (
        <tr key={collection} className={ROW_CLASS} data-testid="mongo-insights-collection">
          <td className={CELL_CLASS}>
            <LongName>{collection}</LongName>
          </td>
          <td className={NUMBER_CELL}>
            {documents === undefined ? UNKNOWN : countText(documents)}
          </td>
          <td className={NUMBER_CELL}>{formatBytesKB(dataBytes)}</td>
          <td className={NUMBER_CELL}>{formatBytesKB(storageBytes)}</td>
          <td className={NUMBER_CELL}>{formatBytesKB(indexBytes)}</td>
        </tr>
      ))}
    </DataTable>
  );
}

function indexesNote(uses: readonly IndexUse[]): string {
  const unused = uses.filter(isUnusedIndex).length;
  if (unused === 0) return 'Every index was used, besides those on _id';
  return `${countText(unused)} of ${countText(uses.length)} never used since the server started counting`;
}

const COUNTED_BY = {
  standalone: 'The server counts from its start, or from when the index was made.',
  replicaSet:
    'Each member of the replica set counts its own operations from its start, and only the member that answered is ' +
    'shown. An index without use here can be busy on a secondary that serves reads: look there before you drop it.',
  sharded:
    'One member of each shard answered, and each counts from its own start. An index without use here can be busy on ' +
    'the other members: look there before you drop it.'
} as const;

function Indexes({
  uses,
  sizes,
  kind
}: {
  readonly uses: readonly IndexUse[];
  readonly sizes: readonly CollectionSize[];
  readonly kind: MongoDatabaseInsights['kind'];
}) {
  if (uses.length === 0) {
    return <p className="text-text-secondary m-0 text-xs">There are no indexes.</p>;
  }
  const bytesOf = new Map(sizes.map(({ collection, indexSizes }) => [collection, indexSizes]));
  const leastUsedFirst = [...uses].sort(
    (a, b) =>
      Number(isUnusedIndex(b)) - Number(isUnusedIndex(a)) ||
      a.operations - b.operations ||
      a.collection.localeCompare(b.collection)
  );
  return (
    <>
      <p data-testid="mongo-insights-counted-by" className="text-text-secondary m-0 text-xs">
        {COUNTED_BY[kind]} A unique index still refuses duplicates and a TTL index still removes
        documents when no query uses them.
      </p>
      <DataTable
        headings={['Index', 'Collection', 'Used', 'Counted since', 'On disk', 'Counted by']}
      >
        {leastUsedFirst.map(use => (
          <IndexRow
            key={`${use.collection}\n${use.name}`}
            use={use}
            bytes={bytesOf.get(use.collection)?.[use.name]}
          />
        ))}
      </DataTable>
    </>
  );
}

function IndexRow({ use, bytes }: { readonly use: IndexUse; readonly bytes: number | undefined }) {
  const { collection, name, key, operations, sinceMs, hosts, isUnique, isTtl, isBuilding } = use;
  const traits = [isUnique && 'unique', isTtl && 'TTL'].filter(Boolean).join(', ');
  return (
    <tr className={ROW_CLASS} data-testid="mongo-insights-index">
      <td className={`${CELL_CLASS} min-w-48`}>
        <div className="flex flex-col gap-0.5">
          <LongName>{name}</LongName>
          <span className="text-text-secondary font-mono">{key}</span>
          {traits && <span className="text-text-secondary">{traits}</span>}
        </div>
      </td>
      <td className={CELL_CLASS}>
        <LongName>{collection}</LongName>
      </td>
      <td className={NUMBER_CELL}>
        {isBuilding ? (
          <StateLabel tone="unknown">Being built</StateLabel>
        ) : isUnusedIndex(use) ? (
          <StateLabel tone="attention">Never</StateLabel>
        ) : (
          `${countText(operations)} times`
        )}
      </td>
      <td className={NUMBER_CELL}>{sinceMs === undefined ? UNKNOWN : timeText(sinceMs)}</td>
      <td className={NUMBER_CELL}>{bytes === undefined ? UNKNOWN : formatBytesKB(bytes)}</td>
      <td className={CELL_CLASS}>
        {hosts.length === 0 ? (
          UNKNOWN
        ) : (
          <ul className="m-0 flex list-none flex-col p-0 font-mono">
            {hosts.map(host => (
              <li key={host}>{host}</li>
            ))}
          </ul>
        )}
      </td>
    </tr>
  );
}
