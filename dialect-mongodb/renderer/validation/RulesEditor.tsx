import { useCallback, useId, useState } from 'react';
import { Input } from '@host/renderer/ui';
import type { QueryPath } from '@ext/dialect-mongodb/shared/schemaFields';
import { CompletionList } from '../completion/CompletionList';
import { useQueryCompletion } from '../completion/useQueryCompletion';
import { TextProblem } from '../documents/TextProblem';
import { completeRulesText } from './rulesCompletion';
import type { DraftReading } from './validationState';

const LINE_PX = 20;
const PADDING_PX = 8;
/** The tallest the list gets, and what one item takes. */
const LIST_PX = 232;
const ITEM_PX = 24;

const PLACEHOLDER = `{
  $jsonSchema: {
    required: ["name"],
    properties: { name: { bsonType: "string" } }
  }
}`;

/** The rules as text, with a list of what can come next at the word that is being typed. */
export function RulesEditor({
  text,
  reading,
  paths,
  onChange
}: {
  readonly text: string;
  readonly reading: DraftReading;
  readonly paths: readonly QueryPath[];
  readonly onChange: (text: string) => void;
}) {
  const complete = useCallback(
    (current: string, cursor: number) => completeRulesText(current, cursor, paths),
    [paths]
  );
  const { listId, items, from, chosen, accept, takesKey, fieldProps } = useQueryCompletion(
    text,
    onChange,
    complete
  );
  const [scroll, setScroll] = useState({ top: 0, left: 0, height: 0 });
  const problemId = useId();

  const before = text.slice(0, from).split('\n');
  const lineEnd = PADDING_PX + before.length * LINE_PX - scroll.top;
  const listHeight = Math.min(LIST_PX, items.length * ITEM_PX + 14);
  const fitsBelow = lineEnd + listHeight <= scroll.height || lineEnd < listHeight + LINE_PX;
  const top = fitsBelow ? lineEnd : lineEnd - LINE_PX - listHeight;
  const column = before[before.length - 1].length;

  const noteScroll = ({ scrollTop, scrollLeft, clientHeight }: HTMLElement) =>
    setScroll({ top: scrollTop, left: scrollLeft, height: clientHeight });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1 p-2">
      <div className="relative min-h-0 flex-1 [&_.field]:h-full [&_.field>div]:h-full">
        <Input
          {...fieldProps}
          multiline
          size="sm"
          aria-label="Validation rules"
          aria-invalid={!reading.ok}
          aria-describedby={reading.ok ? undefined : problemId}
          data-testid="mongo-validation-text"
          value={text}
          placeholder={PLACEHOLDER}
          spellCheck={false}
          className={`h-full resize-none overflow-auto py-2! font-mono! text-xs! leading-5! whitespace-pre ${
            reading.ok ? '' : 'border-error!'
          }`}
          onScroll={event => noteScroll(event.currentTarget)}
          onFocus={event => noteScroll(event.currentTarget)}
          onKeyDown={event => {
            if (takesKey(event)) event.preventDefault();
          }}
        />
        {items.length > 0 && (
          <div
            className="absolute w-96 font-mono text-xs"
            style={{
              top,
              left: `max(0px, min(calc(${column}ch + ${PADDING_PX - scroll.left}px), 100% - 24rem))`
            }}
          >
            <CompletionList id={listId} items={items} chosen={chosen} onAccept={accept} />
          </div>
        )}
      </div>
      {!reading.ok && 'problem' in reading && (
        <TextProblem
          id={problemId}
          testId="mongo-validation-problem"
          text={text}
          problem={reading.problem}
        />
      )}
      {!reading.ok && 'refusal' in reading && (
        <p
          id={problemId}
          role="alert"
          data-testid="mongo-validation-refusal"
          className="text-error m-0 text-xs"
        >
          {reading.refusal}
        </p>
      )}
    </div>
  );
}
