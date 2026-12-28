import { useState } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Button } from '@host/renderer/ui';
import type { ShardShare } from '@ext/dialect-mongodb/shared/topologyOps';
import { countText, percentText, ShareBar } from './topologyParts';

/** More are shown on request, and until then those with the most of the collection. */
const SHARDS_AT_FIRST = 8;

const byShare = (a: ShardShare, b: ShardShare) =>
  b.chunkShare + b.dataShare - (a.chunkShare + a.dataShare);

/** How the chunks and the data of a collection are spread, as bars beside the numbers. */
export function ShardSpread({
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
