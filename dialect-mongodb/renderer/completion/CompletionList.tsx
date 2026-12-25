import { useEffect, useRef } from 'react';
import type { CompletionItem } from '@ext/dialect-mongodb/shared/filterCompletion';
import { optionId } from './useQueryCompletion';

/** The list under a query field. The field keeps the focus, so the mouse must not take it. */
export function CompletionList({
  id,
  items,
  chosen,
  onAccept
}: {
  readonly id: string;
  readonly items: readonly CompletionItem[];
  readonly chosen: number | undefined;
  readonly onAccept: (item: CompletionItem) => void;
}) {
  const chosenOption = useRef<HTMLDivElement>(null);
  useEffect(() => {
    chosenOption.current?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  return (
    <div
      id={id}
      role="listbox"
      aria-label="Suggestions"
      data-testid="mongo-completion"
      className="bg-bg-elevated border-border absolute top-full left-0 z-50 mt-1 max-h-56 w-max max-w-full min-w-64 overflow-y-auto rounded-md border py-1 shadow-lg"
      onMouseDown={event => event.preventDefault()}
    >
      {items.map((item, at) => (
        <div
          key={item.label}
          id={optionId(id, at)}
          ref={at === chosen ? chosenOption : undefined}
          role="option"
          aria-selected={at === chosen}
          className={`flex cursor-pointer items-baseline gap-4 px-3 py-1 text-xs ${
            at === chosen ? 'bg-bg-active' : 'hover:bg-bg-hover'
          }`}
          onClick={() => onAccept(item)}
        >
          <span
            className={`min-w-0 truncate font-mono ${
              item.kind === 'field' ? 'text-text-primary' : 'text-sql-keyword'
            }`}
          >
            {item.label}
          </span>
          <span className="text-text-muted ml-auto shrink-0">{item.detail}</span>
        </div>
      ))}
    </div>
  );
}
