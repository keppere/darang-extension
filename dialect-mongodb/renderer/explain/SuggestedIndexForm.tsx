import type { MongoCreateIndexResult } from '@ext/dialect-mongodb/shared/indexOps';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type { MongoCollectionRef } from '../collectionTabs';
import { NewIndexForm } from '../indexes/NewIndexForm';
import { KEY_REASONS } from './planText';
import type { SuggestedIndex } from './SuggestionLine';

/** Why the index has these keys, and its form, filled in. */
export function SuggestedIndexForm({
  target,
  suggestion: { keys, leftOut, collationEjson, name },
  onClose,
  onCreated
}: {
  readonly target: MongoCollectionRef;
  readonly suggestion: SuggestedIndex;
  readonly onClose: () => void;
  readonly onCreated: (result: MongoCreateIndexResult) => void;
}) {
  const collation = collationEjson && shellText(readEjson(collationEjson));
  return (
    <NewIndexForm
      target={target}
      start={{ keys, name, collation }}
      onClose={onClose}
      onCreated={onCreated}
    >
      <div className="text-text-secondary flex flex-col gap-2 text-xs">
        <ol className="m-0 flex list-decimal flex-col gap-1 pl-5" aria-label="Keys, in this order">
          {keys.map(({ field, kind, role }) => (
            <li key={field} data-testid="mongo-explain-key" data-field={field} data-kind={kind}>
              <span className="text-text-primary font-mono font-semibold wrap-anywhere">
                {field}
              </span>{' '}
              <span className="text-text-primary">
                {kind === 'asc' ? 'ascending' : 'descending'}
              </span>
              : {KEY_REASONS[role]}
            </li>
          ))}
        </ol>
        {collation && (
          <p className="m-0">
            With the collation of the query, <span className="font-mono">{collation}</span>. Without
            it the query could not use the index for texts.
          </p>
        )}
        {leftOut.length > 0 && (
          <div data-testid="mongo-explain-left-out">
            <p className="m-0">The index does nothing for:</p>
            <ul className="m-0 list-disc pl-5">
              {leftOut.map(({ part, reason }, at) => (
                <li key={at}>
                  <span className="font-mono">{part}</span> {reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="m-0">An index takes space and makes each write a little slower.</p>
      </div>
    </NewIndexForm>
  );
}
