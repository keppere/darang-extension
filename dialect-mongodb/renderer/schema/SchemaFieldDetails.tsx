import { Button } from '@host/renderer/ui';
import { indexDirectionsText } from '@ext/dialect-mongodb/shared/indexChanges';
import type { SchemaRow } from '@ext/dialect-mongodb/shared/schemaRows';
import type { MongoCollectionRef } from '../collectionTabs';
import { useMongoIndexes, type MongoIndexes } from '../indexes/useMongoIndexes';
import { DetailActions, DetailList } from '../table/DetailList';
import { createIndexOn, filterDocumentsBy } from './schemaActions';

/** All that was found of one field, and the indexes a query on it can use. */
export function SchemaFieldDetails({
  target,
  row: { types, presence, examples, queryPath }
}: {
  readonly target: MongoCollectionRef;
  readonly row: SchemaRow;
}) {
  const indexes = useMongoIndexes(target);
  return (
    <div data-testid="mongo-schema-details" className="min-h-0 flex-1 overflow-y-auto">
      {queryPath !== undefined && (
        <DetailActions>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-schema-filter-by"
            onClick={() => filterDocumentsBy(target, queryPath)}
          >
            Filter Documents
          </Button>
          <Button
            variant="secondary"
            size="sm"
            data-testid="mongo-schema-index-on"
            onClick={() => createIndexOn(target, queryPath)}
          >
            Create Index
          </Button>
        </DetailActions>
      )}
      <DetailList
        details={[
          {
            label: 'In a query',
            value: queryPath && <code className="font-mono">{queryPath}</code>
          },
          {
            label: 'Types',
            value: (
              <Lines
                lines={types.map(({ label, share }) =>
                  share ? `${label}, ${share} of its values` : label
                )}
              />
            )
          },
          { label: 'Present', value: presence && `${presence.text}. ${presence.detail}.` },
          { label: 'Examples', value: examples.length > 0 && <Lines lines={examples} isCode /> },
          {
            label: 'Indexes that start with it',
            value: queryPath && <IndexesOn path={queryPath} indexes={indexes} />
          }
        ]}
      />
    </div>
  );
}

function Lines({
  lines,
  isCode = false
}: {
  readonly lines: readonly string[];
  readonly isCode?: boolean;
}) {
  return (
    <ul className={`m-0 flex list-none flex-col gap-1 p-0 ${isCode ? 'font-mono' : ''}`}>
      {lines.map(line => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function IndexesOn({
  path,
  indexes: { list, error, isLoading }
}: {
  readonly path: string;
  readonly indexes: MongoIndexes;
}) {
  if (list) {
    const starting = list.indexes.filter(({ keys }) => keys[0]?.field === path);
    if (starting.length === 0) return 'None';
    return (
      <Lines lines={starting.map(({ name, keys }) => `${name}: ${indexDirectionsText(keys)}`)} />
    );
  }
  if (isLoading) return 'Reading the indexes…';
  return error ? `Not known: ${error}` : 'Not known';
}
