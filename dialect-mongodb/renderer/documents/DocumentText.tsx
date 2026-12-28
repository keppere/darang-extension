import { useDeferredValue, useId, useMemo, useState, type KeyboardEvent } from 'react';
import { Button, Input } from '@host/renderer/ui';
import { readObjectText } from '@ext/dialect-mongodb/shared/mongoFilterText';
import { prettyShellText, shellKey, shellText } from '@ext/dialect-mongodb/shared/mongoShellText';
import { mongoObject, objectEntry, type MongoObject } from '@ext/dialect-mongodb/shared/mongoValue';
import { newObjectId } from '@ext/dialect-mongodb/shared/newObjectId';
import { setTypedText, useTypedText } from './stagedEdits.store';
import { TextProblem } from './TextProblem';

interface DocumentTextProps {
  readonly tabId: string;
  readonly rowKey: string;
  readonly document: MongoObject;
  /** Nobody has written its fields yet. */
  readonly isNew: boolean;
  /** Why it cannot be changed. */
  readonly refusal?: string;
  /** Gives the reason when the document is refused. */
  readonly onApply: (document: MongoObject) => string | undefined;
}

/** A whole document as shell text. */
export function DocumentText({
  tabId,
  rowKey,
  document,
  isNew,
  refusal,
  onApply
}: DocumentTextProps) {
  const problemId = useId();
  // A change made in the table shows here too, unless there is typed text it would throw away.
  const start = useMemo(() => startingText(document, isNew), [document, isNew]);
  const typed = useTypedText(tabId, rowKey);
  const text = typed ?? start;
  const [problem, setProblem] = useState<string>();
  // Reading a document of several megabytes must not hold up typing.
  const shownText = useDeferredValue(text);
  const read = useMemo(() => readObjectText(shownText), [shownText]);
  const isDirty = typed !== undefined;

  const change = (next: string) => {
    setTypedText(tabId, next === start ? undefined : { key: rowKey, text: next });
    setProblem(undefined);
  };
  const apply = () => {
    const written = readObjectText(text);
    if (!written.ok) return;
    const refused = onApply(withId(written.object ?? mongoObject()));
    setProblem(refused);
    if (refused === undefined) setTypedText(tabId, undefined);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
    event.preventDefault();
    if (isDirty) apply();
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-3"
      data-testid="mongo-document-editor"
      onKeyDown={handleKeyDown}
    >
      <Input
        multiline
        rows={22}
        size="sm"
        aria-label="Document"
        data-testid="mongo-document-text"
        className={`resize-y font-mono! ${read.ok ? '' : 'border-error!'}`}
        value={text}
        readOnly={refusal !== undefined}
        autoFocus={isNew}
        spellCheck={false}
        aria-invalid={!read.ok}
        aria-describedby={read.ok ? undefined : problemId}
        onChange={event => change(event.target.value)}
      />
      {!read.ok && (
        <TextProblem
          id={problemId}
          testId="mongo-document-problem"
          text={shownText}
          problem={read.problem}
        />
      )}
      {(problem ?? refusal) && (
        <p
          role={problem ? 'alert' : undefined}
          data-testid="mongo-document-refusal"
          className={`m-0 text-xs ${problem ? 'text-error' : 'text-text-secondary'}`}
        >
          {problem ?? refusal}
        </p>
      )}
      <div className="flex items-center gap-2">
        <span className="text-text-muted flex-1 text-xs">In shell syntax. Ctrl+Enter applies.</span>
        <Button variant="secondary" size="sm" disabled={!isDirty} onClick={() => change(start)}>
          Undo
        </Button>
        <Button
          variant="primary"
          size="sm"
          data-testid="mongo-document-apply"
          disabled={!isDirty || !read.ok}
          onClick={apply}
        >
          Apply
        </Button>
      </div>
    </div>
  );
}

/** A new document starts with an empty line to write its fields on. */
function startingText(document: MongoObject, isNew: boolean): string {
  if (!isNew) return prettyShellText(document);
  const fields = document.entries.map(
    ([key, value]) => `  ${shellKey(key)}: ${shellText(value)},\n`
  );
  return `{\n${fields.join('')}  \n}`;
}

/** The server would choose an `_id` of its own, and a save without an answer could then add the document twice. */
function withId(document: MongoObject): MongoObject {
  return objectEntry(document, '_id')
    ? document
    : mongoObject([['_id', newObjectId()], ...document.entries]);
}
