import { formatBytesKB } from '@host/renderer/platform';
import { DetailList } from '../table/DetailList';
import { countText, timeText } from '../topology/topologyParts';
import { traitsText, usedText, type DatabaseRow } from './databaseRows';

export function DatabaseRowDetails({ row }: { readonly row: DatabaseRow }) {
  return (
    <div data-testid="mongo-insights-details" className="min-h-0 flex-1 overflow-y-auto">
      {row.kind === 'collection' ? (
        <DetailList
          details={[
            {
              label: 'Documents',
              value: row.documents === undefined ? 'Not known' : countText(row.documents)
            },
            { label: 'Data', value: `${formatBytesKB(row.dataBytes)}, before compression` },
            { label: 'On disk', value: `${formatBytesKB(row.storageBytes)}, without the indexes` },
            { label: 'Indexes on disk', value: formatBytesKB(row.indexBytes) },
            ...Object.entries(row.indexSizes).map(([name, bytes]) => ({
              label: name,
              value: formatBytesKB(bytes)
            }))
          ]}
        />
      ) : (
        <DetailList
          details={[
            { label: 'Collection', value: row.collection },
            { label: 'Keys', value: <code className="font-mono">{row.key}</code> },
            { label: 'Used', value: usedText(row) },
            {
              label: 'Counted since',
              value: row.sinceMs === undefined ? 'Not known' : timeText(row.sinceMs)
            },
            { label: 'Counted by', value: row.hosts.join(', ') },
            { label: 'On disk', value: row.bytes !== undefined && formatBytesKB(row.bytes) },
            { label: 'Kind', value: traitsText(row) }
          ]}
        />
      )}
    </div>
  );
}
