import { prettyShellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoValue } from '@ext/dialect-mongodb/shared/mongoValue';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';

const MAX_VALUE_TEXT = 20_000;

/** A field's value in one version of a document, in a table that compares them. */
export function VersionCell({
  value,
  isChanged = false
}: {
  readonly value?: MongoValue;
  readonly isChanged?: boolean;
}) {
  return (
    <td
      className={`border-border-subtle border-b px-2 py-1 align-top ${isChanged ? 'bg-warning-subtle' : ''}`}
    >
      {value ? (
        <pre className="text-text-primary m-0 max-h-60 overflow-auto font-mono break-words whitespace-pre-wrap select-text">
          {clipText(prettyShellText(value), MAX_VALUE_TEXT)}
        </pre>
      ) : (
        <span className="text-text-muted italic">not there</span>
      )}
    </td>
  );
}
