import type { ReactNode } from 'react';
import { formatBytesKB } from '@host/renderer/platform';
import { Badge } from '@host/renderer/ui';
import type { MongoIndex } from '@ext/dialect-mongodb/shared/indexOps';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';

const DIRECTIONS: ReadonlyMap<string, string> = new Map([
  ['1', '↑'],
  ['-1', '↓']
]);
const DIRECTION_NAMES: ReadonlyMap<string, string> = new Map([
  ['1', 'ascending'],
  ['-1', 'descending']
]);

const UNKNOWN = '–';

/** The options that hold a value, each with it in shell syntax. */
function optionTexts(index: MongoIndex): { label: string; text: string }[] {
  const { partialFilterEjson, collationEjson, otherOptions } = index;
  return [
    ...(partialFilterEjson
      ? [{ label: 'partial', text: shellText(readEjson(partialFilterEjson)) }]
      : []),
    ...(collationEjson ? [{ label: 'collation', text: shellText(readEjson(collationEjson)) }] : []),
    ...(otherOptions ? [{ label: 'also', text: otherOptions }] : [])
  ];
}

export function IndexRow({
  index,
  children
}: {
  readonly index: MongoIndex;
  /** The buttons at the end of the row. */
  readonly children: ReactNode;
}) {
  const { name, keys, sizeBytes, use, expireAfterSeconds } = index;
  const since = use?.sinceMs === undefined ? undefined : new Date(use.sinceMs).toLocaleString();
  const texts = optionTexts(index);
  return (
    <tr
      data-testid="mongo-index"
      data-index={name}
      className="border-border-subtle hover:bg-bg-hover border-b align-top"
    >
      <td className="text-text-primary max-w-64 min-w-40 px-3 py-2 font-mono wrap-anywhere">
        {name}
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono">
          {keys.map(({ field, direction }) => (
            <span key={field} className="text-text-primary">
              {field}{' '}
              <span
                className="text-text-muted"
                title={DIRECTION_NAMES.get(direction)}
                aria-label={DIRECTION_NAMES.get(direction)}
              >
                {DIRECTIONS.get(direction) ?? direction}
              </span>
            </span>
          ))}
        </div>
      </td>
      <td className="px-3 py-2">
        <div className="flex flex-wrap gap-1">
          {index.isBuilding && <Badge variant="warning">building</Badge>}
          {index.isHidden && <Badge variant="warning">hidden</Badge>}
          {index.isUnique && <Badge>unique</Badge>}
          {index.isSparse && <Badge>sparse</Badge>}
          {expireAfterSeconds !== undefined && (
            <Badge title="Documents are deleted this long after the date in the field">
              expires after {expireAfterSeconds.toLocaleString('en-US')} s
            </Badge>
          )}
        </div>
        {texts.map(({ label, text }) => (
          <div
            key={label}
            className="text-text-secondary mt-1 line-clamp-2 max-w-80 wrap-anywhere"
            title={text}
          >
            {label} <code className="font-mono">{text}</code>
          </div>
        ))}
      </td>
      <td className="text-text-secondary px-3 py-2 whitespace-nowrap tabular-nums">
        {sizeBytes === undefined ? UNKNOWN : formatBytesKB(sizeBytes)}
      </td>
      <td
        className="text-text-secondary px-3 py-2 whitespace-nowrap tabular-nums"
        title={since && `Since ${since}, when the server last started to count`}
      >
        {use ? `${use.operations.toLocaleString('en-US')} times` : UNKNOWN}
      </td>
      <td className="px-3 py-1">{children}</td>
    </tr>
  );
}
