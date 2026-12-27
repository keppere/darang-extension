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
import { MongoTable } from '../table/MongoTable';
import { countText, Section } from '../topology/topologyParts';
import {
  COLLECTION_COLUMNS,
  databaseRowId,
  databaseRows,
  INDEX_COLUMNS,
  type DatabaseRow
} from './databaseRows';
import { Figure, Figures } from './insightsParts';
import type { PolledRead } from './usePolledRead';

const problemOf = (part: TopologyPart<unknown>) =>
  part.kind === 'refused' ? part.problem : undefined;

export function DatabaseSections({
  database,
  reading: { value, readAtMs, error, isLoading },
  filter,
  onOpen,
  onSelect
}: {
  readonly database: string;
  readonly reading: PolledRead<MongoDatabaseInsights>;
  readonly filter: string;
  readonly onOpen: (row: DatabaseRow) => void;
  readonly onSelect: (row: DatabaseRow) => void;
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
  const rows = databaseRows(value);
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
        {collections.kind === 'read' && (
          <MongoTable
            tableKey="mongo-insights-collections"
            testId="mongo-insights-collection-list"
            rows={rows.collections}
            rowId={databaseRowId}
            columns={COLLECTION_COLUMNS}
            filter={filter}
            isEmbedded
            onOpen={onOpen}
            onSelect={onSelect}
            emptyText="This database has no collections."
          />
        )}
      </Section>
      <Section
        testId="mongo-insights-indexes"
        title="Index use"
        note={indexes.kind === 'read' && indexesNote(indexes.value)}
        problem={problemOf(indexes)}
      >
        {indexes.kind === 'read' && (
          <>
            <p data-testid="mongo-insights-counted-by" className="text-text-secondary m-0 text-xs">
              {COUNTED_BY[kind]} A unique index still refuses duplicates and a TTL index still
              removes documents when no query uses them.
            </p>
            <MongoTable
              tableKey="mongo-insights-indexes"
              testId="mongo-insights-index-list"
              rows={rows.indexes}
              rowId={databaseRowId}
              columns={INDEX_COLUMNS}
              filter={filter}
              isEmbedded
              onOpen={onOpen}
              onSelect={onSelect}
              emptyText="There are no indexes."
            />
          </>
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
