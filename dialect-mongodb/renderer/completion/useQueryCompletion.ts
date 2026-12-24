import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent
} from 'react';
import {
  completeQueryText,
  type CompletedText,
  type Completion,
  type CompletionItem
} from '@ext/dialect-mongodb/shared/filterCompletion';
import type { QueryPath } from '@ext/dialect-mongodb/shared/schemaFields';

type TextField = HTMLInputElement | HTMLTextAreaElement;

export interface CompletionSource {
  readonly completed: CompletedText;
  readonly paths: readonly QueryPath[];
}

/** For a text that is no filter, sort or projection. */
export type CompleteText = (text: string, cursor: number) => Completion | undefined;

/** Keys that take the cursor away from what was being typed. */
const CURSOR_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

export const optionId = (listId: string, at: number) => `${listId}-${at}`;

/**
 * What can come next in a query field. The list opens on typing or Ctrl+Space. Tab takes the first item; Enter takes one
 * only after the arrows chose it, because Enter runs the query.
 */
export function useQueryCompletion(
  text: string,
  onChange: (text: string) => void,
  source: CompletionSource | CompleteText | undefined
) {
  const listId = useId();
  const field = useRef<TextField>(null);
  /** Where the cursor goes once the text with the accepted item is drawn. */
  const nextCursor = useRef<number>(undefined);
  const [cursor, setCursor] = useState(0);
  const [isWanted, setIsWanted] = useState(false);
  const [chosen, setChosen] = useState<number>();

  const complete = (from: CompletionSource | CompleteText) =>
    typeof from === 'function'
      ? from(text, cursor)
      : completeQueryText(text, cursor, from.paths, from.completed);
  const completion = source && isWanted ? complete(source) : undefined;
  const items = completion?.items ?? [];

  useLayoutEffect(() => {
    if (nextCursor.current === undefined) return;
    field.current?.setSelectionRange(nextCursor.current, nextCursor.current);
    nextCursor.current = undefined;
  }, [text]);

  const close = () => {
    setIsWanted(false);
    setChosen(undefined);
  };

  const accept = (item: CompletionItem) => {
    if (!completion) return;
    const at = completion.from + item.cursorAt;
    nextCursor.current = at;
    setCursor(at);
    setChosen(undefined);
    onChange(text.slice(0, completion.from) + item.insert + text.slice(completion.to));
  };

  /** Whether the key was for the list. */
  const takesKey = (event: KeyboardEvent<TextField>): boolean => {
    if (event.nativeEvent.isComposing) return false;
    if (source && event.key === ' ' && event.ctrlKey) {
      setCursor(event.currentTarget.selectionStart ?? text.length);
      setIsWanted(true);
      return true;
    }
    if (CURSOR_KEYS.has(event.key)) close();
    if (items.length === 0) return false;
    switch (event.key) {
      case 'ArrowDown':
        setChosen(chosen === undefined ? 0 : (chosen + 1) % items.length);
        return true;
      case 'ArrowUp':
        setChosen(((chosen ?? 0) - 1 + items.length) % items.length);
        return true;
      case 'Tab':
        if (event.shiftKey) return false;
        accept(items[chosen ?? 0]);
        return true;
      case 'Enter':
        if (chosen === undefined || event.shiftKey) return false;
        accept(items[chosen]);
        return true;
      case 'Escape':
        close();
        return true;
      default:
        return false;
    }
  };

  return {
    listId,
    items,
    /** Where the word that an item takes the place of starts. */
    from: completion?.from ?? 0,
    chosen,
    accept,
    close,
    takesKey,
    fieldProps: {
      ref: field,
      onChange: (event: ChangeEvent<TextField>) => {
        setCursor(event.target.selectionStart ?? event.target.value.length);
        setIsWanted(true);
        setChosen(undefined);
        onChange(event.target.value);
      },
      onBlur: close,
      onClick: (event: SyntheticEvent<TextField>) => {
        close();
        setCursor(event.currentTarget.selectionStart ?? 0);
      },
      ...(source && {
        role: 'combobox',
        'aria-autocomplete': 'list' as const,
        'aria-expanded': items.length > 0,
        'aria-controls': items.length > 0 ? listId : undefined,
        'aria-activedescendant': chosen === undefined ? undefined : optionId(listId, chosen)
      })
    }
  };
}
