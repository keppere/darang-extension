// ──────────────────────────────────────────────
// ShardedCollectionList.tsx: each sharded collection with its key, and how its chunks and data are spread.
//
// The chunks of all are counted in one read. The data takes one read for each collection, so the first ones are measured
// and the rest on request.
// ──────────────────────────────────────────────

import { useMemo, useState } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Badge, Button } from '@host/renderer/ui';
import {
  shardShares,
  type ShardedCollection,
  type ShardedCollections,
  type ShardShare
} from '@ext/dialect-mongodb/shared/topologyOps';
import {
  CELL_CLASS,
  countText,
  DataTable,
  LongName,
  percentText,
  Problem,
  ROW_CLASS,
  ShareBar
} from './topologyParts';
import { useShardData } from './useTopology';

const MEASURED_AT_FIRST = 20;
/** More are shown on request, and until then those with the most of the collection. */
const SHARDS_AT_FIRST = 8;

export function ShardedCollectionList({
  connectionId,
  isConnected,
  collections: { items, chunksProblem },
  shardNames
}: {
  readonly connectionId: string;
  readonly isConnected: boolean;
  readonly collections: ShardedCollections;
  readonly shardNames: readonly string[];
}) {
  const [measuresAll, setMeasuresAll] = useState(false);
  const measured = useMemo(
    () => (measuresAll ? items : items.slice(0, MEASURED_AT_FIRST)),
    [items, measuresAll]
  );
  const { dataOf, error, isLoading } = useShardData(connectionId, measured);

  if (items.length === 0) {
    return <p className="text-text-secondary m-0 text-xs">No collection is sharded.</p>;
  }
  return (
    <>
      {chunksProblem && <Problem>{chunksProblem}</Problem>}
      {error && <Problem>The data could not be measured. {error}</Problem>}
      <DataTable headings={['Collection', 'Shard key', 'Chunks and data on each shard']}>
        {items.map((collection, index) => {
          const data = dataOf(collection);
          return (
            <CollectionRow
              key={`${collection.database}.${collection.collection}`}
              collection={collection}
              shares={shardShares(
                shardNames,
                collection.chunks,
                data?.kind === 'read' ? data.value : undefined
              )}
              dataProblem={data?.kind === 'refused' ? data.problem : undefined}
              isMeasuring={isLoading && !data && index < measured.length}
            />
          );
        })}
      </DataTable>
      {items.length > measured.length && (
        <div className="text-text-secondary flex items-center gap-2 text-xs">
          The data of the first {MEASURED_AT_FIRST} is measured.
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-topology-measure-all"
            disabled={!isConnected}
            onClick={() => setMeasuresAll(true)}
          >
            Measure all {countText(items.length)}
          </Button>
        </div>
      )}
    </>
  );
}

function CollectionRow({
  collection: { database, collection, key, isUnique, isTimeSeries, isBalancingOff },
  shares,
  dataProblem,
  isMeasuring
}: {
  readonly collection: ShardedCollection;
  readonly shares: readonly ShardShare[];
  readonly dataProblem: string | undefined;
  readonly isMeasuring: boolean;
}) {
  const name = `${database}.${collection}`;
  return (
    <tr data-testid="mongo-topology-collection" data-collection={name} className={ROW_CLASS}>
      <th scope="row" className={`${CELL_CLASS} text-text-primary font-normal`}>
        <LongName>
          {database}.<wbr />
          {collection}
        </LongName>
        <span className="mt-1 flex flex-wrap gap-1 empty:hidden">
          {isTimeSeries && <Badge>time series</Badge>}
          {isUnique && <Badge>unique key</Badge>}
          {isBalancingOff && (
            <Badge variant="warning" title="The balancer leaves this collection alone">
              not balanced
            </Badge>
          )}
        </span>
      </th>
      <td className={`${CELL_CLASS} text-text-secondary font-mono`}>
        {key.map(({ field, direction }) => (
          <div key={field}>
            <LongName>
              {field}: {direction}
            </LongName>
          </div>
        ))}
      </td>
      <td className={`${CELL_CLASS} w-3/5`}>
        <Spread shares={shares} isMeasuring={isMeasuring} />
        {dataProblem && (
          <div className="mt-1">
            <Problem>{dataProblem}</Problem>
          </div>
        )}
      </td>
    </tr>
  );
}

const byShare = (a: ShardShare, b: ShardShare) =>
  b.chunkShare + b.dataShare - (a.chunkShare + a.dataShare);

function Spread({
  shares,
  isMeasuring
}: {
  readonly shares: readonly ShardShare[];
  readonly isMeasuring: boolean;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const isCut = !showsAll && shares.length > SHARDS_AT_FIRST;
  const shown = isCut ? [...shares].sort(byShare).slice(0, SHARDS_AT_FIRST) : shares;
  return (
    <div className="grid grid-cols-[auto_minmax(2rem,1fr)_auto_minmax(2rem,1fr)_auto] gap-x-2 gap-y-1">
      {shown.map(share => (
        <ShardLine key={share.shard} share={share} isMeasuring={isMeasuring} />
      ))}
      {isCut && (
        <Button
          variant="ghost"
          size="sm"
          className="col-span-full justify-self-start"
          data-testid="mongo-topology-all-shards"
          onClick={() => setShowsAll(true)}
        >
          Show all {countText(shares.length)} shards
        </Button>
      )}
    </div>
  );
}

function ShardLine({
  share: { shard, chunks, dataBytes, chunkShare, dataShare },
  isMeasuring
}: {
  readonly share: ShardShare;
  readonly isMeasuring: boolean;
}) {
  return (
    <div
      data-testid="mongo-topology-spread"
      data-shard={shard}
      className="text-text-secondary col-span-full grid grid-cols-subgrid items-center tabular-nums"
    >
      <span className="text-text-primary max-w-32 truncate font-mono" title={shard}>
        {shard}
      </span>
      {chunks === undefined ? (
        <span className="col-span-2">chunks not known</span>
      ) : (
        <>
          <ShareBar of="chunks" share={chunkShare} />
          <span className="whitespace-nowrap">
            {countText(chunks)} {chunks === 1 ? 'chunk' : 'chunks'}, {percentText(chunkShare)}
          </span>
        </>
      )}
      {dataBytes === undefined ? (
        <span className="text-text-muted col-span-2">{isMeasuring && 'measuring…'}</span>
      ) : (
        <>
          <ShareBar of="data" share={dataShare} />
          <span className="whitespace-nowrap" title="Before compression">
            {formatBytesKB(dataBytes)}, {percentText(dataShare)}
          </span>
        </>
      )}
    </div>
  );
}
