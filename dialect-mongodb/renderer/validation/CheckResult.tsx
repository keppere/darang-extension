import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { prettyShellText, shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type {
  MongoFailingDocument,
  MongoValidatorTest
} from '@ext/dialect-mongodb/shared/validationOps';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';
import { DetailList, DetailText } from '../table/DetailList';
import { MongoTable } from '../table/MongoTable';
import type { MongoColumn } from '../table/mongoTableRows';
import type { CheckOutcome } from './useRulesCheck';
import { checkText, partialText } from './validationText';

const MAX_ID_TEXT = 200;
const MAX_DOCUMENT_TEXT = 20_000;

/** How many documents break the rules, or why nobody knows. */
export function CheckSummary({ outcome }: { readonly outcome: CheckOutcome }) {
  if (outcome.kind === 'stopped') {
    return (
      <p data-testid="mongo-validation-stopped" className="text-text-secondary m-0 text-xs">
        The check was stopped, so it is not known how many documents break the rules.
      </p>
    );
  }
  if (outcome.kind === 'failed') {
    return (
      <p
        role="alert"
        data-testid="mongo-validation-check-error"
        className="text-error m-0 text-xs break-words"
      >
        The documents could not be checked: {outcome.message}
      </p>
    );
  }
  const partial = partialText(outcome.test);
  return (
    <div role="status" data-testid="mongo-validation-summary" className="text-xs">
      <p className="text-text-primary m-0 font-medium">{checkText(outcome.test)}</p>
      {partial && <p className="text-warning-text m-0 mt-0.5">{partial}</p>}
    </div>
  );
}

const COLUMNS: readonly MongoColumn<MongoFailingDocument>[] = [
  { name: '_id', text: ({ idEjson }) => idText(idEjson) },
  {
    name: 'Fields',
    text: ({ failed }) => failed.map(({ path }) => path || 'the document').join(', ') || undefined
  },
  { name: 'Rules', text: ({ failed }) => failed.map(({ rule }) => rule).join(', ') || undefined }
];

const idText = (idEjson: string) => clipText(shellText(readEjson(idEjson)), MAX_ID_TEXT);

export const failingId = ({ idEjson }: MongoFailingDocument) => idEjson;

/** The first documents that break the rules, and which rule of which field. */
export function FailingDocuments({
  test: { first, failing },
  onOpen,
  onSelect
}: {
  readonly test: MongoValidatorTest;
  readonly onOpen: (document: MongoFailingDocument) => void;
  readonly onSelect: (document: MongoFailingDocument) => void;
}) {
  if (first.length === 0) return null;
  return (
    <>
      {failing > first.length && (
        <p className="text-text-secondary m-0 text-xs">The first {first.length}:</p>
      )}
      <MongoTable
        tableKey="mongo-validation-failing"
        testId="mongo-validation-failing"
        rows={first}
        rowId={failingId}
        columns={COLUMNS}
        isEmbedded
        onOpen={onOpen}
        onSelect={onSelect}
        emptyText="Every document meets the rules."
      />
    </>
  );
}

export function FailingDocument({
  document: { idEjson, documentEjson, failed }
}: {
  readonly document: MongoFailingDocument;
}) {
  return (
    <div data-testid="mongo-validation-document" className="min-h-0 flex-1 overflow-y-auto">
      <DetailList
        details={[
          { label: '_id', value: <code className="font-mono">{idText(idEjson)}</code> },
          ...failed.map(({ path, rule }) => ({ label: path || 'The document', value: rule }))
        ]}
      />
      <DetailText
        label="Document"
        text={
          documentEjson === undefined
            ? 'Too large to show here'
            : clipText(prettyShellText(readEjson(documentEjson)), MAX_DOCUMENT_TEXT)
        }
      />
    </div>
  );
}
