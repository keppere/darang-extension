import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { readEjson } from '@ext/dialect-mongodb/shared/mongoEjson';
import { prettyShellText, shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import type {
  MongoFailingDocument,
  MongoValidatorTest
} from '@ext/dialect-mongodb/shared/validationOps';
import { clipText } from '@ext/dialect-mongodb/shared/valueText';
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

/** The first documents that break the rules, and which rule of which field. */
export function FailingDocuments({ test }: { readonly test: MongoValidatorTest }) {
  if (test.first.length === 0) return null;
  return (
    <div>
      {test.failing > test.first.length && (
        <p className="text-text-secondary m-0 mb-1 text-xs">The first {test.first.length}:</p>
      )}
      <ul className="m-0 flex list-none flex-col p-0">
        {test.first.map(document => (
          <FailingDocument key={document.idEjson} document={document} />
        ))}
      </ul>
    </div>
  );
}

function FailingDocument({ document }: { readonly document: MongoFailingDocument }) {
  const [isOpen, setIsOpen] = useState(false);
  const { idEjson, documentEjson, failed } = document;
  const Chevron = isOpen ? ChevronDown : ChevronRight;
  const id = clipText(shellText(readEjson(idEjson)), MAX_ID_TEXT);
  return (
    <li
      data-testid="mongo-validation-failing"
      className="border-border-subtle border-t py-1 text-xs first:border-t-0"
    >
      <div className="flex items-start gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="h-5! shrink-0 px-1! font-mono!"
          aria-expanded={isOpen}
          disabled={documentEjson === undefined}
          title={documentEjson === undefined ? 'Too large to show here' : 'Show the document'}
          onClick={() => setIsOpen(!isOpen)}
        >
          <Chevron size={12} aria-hidden="true" />
          {id}
        </Button>
        {failed.length > 0 && (
          <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0 pt-0.5">
            {failed.map(({ path, rule }) => (
              <li key={`${path} ${rule}`} className="text-text-secondary break-words">
                <code className="text-text-primary font-mono">{path || 'The document'}</code> {rule}
              </li>
            ))}
          </ul>
        )}
      </div>
      {isOpen && documentEjson !== undefined && (
        <pre className="bg-bg-panel text-text-primary m-0 mt-1 max-h-60 overflow-auto rounded-md p-2 font-mono text-xs select-text">
          {clipText(prettyShellText(readEjson(documentEjson)), MAX_DOCUMENT_TEXT)}
        </pre>
      )}
    </li>
  );
}
