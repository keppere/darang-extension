import { useMemo, useState } from 'react';
import type { MongoTopology, ShardedCollection } from '@ext/dialect-mongodb/shared/topologyOps';
import { topologyRows, type TopologyRows } from './topologyRows';
import { useShardData } from './useTopology';

const MEASURED_AT_FIRST = 20;
const NONE: readonly ShardedCollection[] = [];

export interface CollectionRowsReading {
  readonly rows: TopologyRows;
  readonly measuredCount: number;
  /** Why the data of the collections is not known. */
  readonly error?: string;
  /** Present while some collections are not measured. */
  readonly onMeasureAll?: () => void;
}

/**
 * The rows of a topology. The chunks of all collections are counted in one read, but the data takes one read for each, so the
 * first ones are measured and the rest on request.
 */
export function useTopologyRows(
  connectionId: string,
  topology: MongoTopology | undefined
): CollectionRowsReading {
  const [measuresAll, setMeasuresAll] = useState(false);
  const collections =
    topology?.kind === 'sharded' && topology.collections.kind === 'read'
      ? topology.collections.value.items
      : NONE;
  const measured = useMemo(
    () => (measuresAll ? collections : collections.slice(0, MEASURED_AT_FIRST)),
    [collections, measuresAll]
  );
  const { dataOf, error, isLoading } = useShardData(connectionId, measured);
  const rows = useMemo(() => {
    const pending = new Set(isLoading ? measured : NONE);
    return topologyRows(topology, dataOf, collection => pending.has(collection));
  }, [topology, dataOf, isLoading, measured]);
  return {
    rows,
    measuredCount: measured.length,
    error,
    onMeasureAll: collections.length > measured.length ? () => setMeasuresAll(true) : undefined
  };
}
