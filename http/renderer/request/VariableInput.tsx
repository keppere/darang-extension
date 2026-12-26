import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type FocusEvent,
  type ReactNode
} from 'react';
import { Input, PickButton, SuggestInput, type PickList } from '@host/renderer/ui';
import { hasOwnNames, variableChoices, withReference, type ChoiceLimits } from './variableChoices';
import type { VariablePlaces } from './variableDetails';

/** The variables that the boxes of a form can use. */
export interface OfferedVariables {
  places: VariablePlaces;
  /** Names that a request of the collection captures, with a value or without one yet. */
  toCapture: readonly string[];
  /** Said where there is no secret and no variable. */
  emptyNote: string;
  /** To where names are made. */
  action?: PickList['action'];
}

const Offered = createContext<OfferedVariables | undefined>(undefined);

/** Gives every `VariableInput` in it a button with these variables. */
export function VariablesOffered({
  children,
  ...offered
}: OfferedVariables & { children: ReactNode }) {
  return <Offered.Provider value={offered}>{children}</Offered.Provider>;
}

type InputProps = ComponentProps<typeof Input>;
type TextBox = HTMLInputElement | HTMLTextAreaElement;

export interface VariableInputProps
  extends Omit<InputProps, 'value' | 'onChange' | 'ref' | 'rightIcon'>, ChoiceLimits {
  value: string;
  /** Takes what is typed, and the text with a variable that was chosen. */
  onText: (text: string) => void;
  /** Usual texts, offered beneath the box. */
  suggestions?: readonly string[];
  /** A variable replaces all of the text: half a credential and a variable are no credential. */
  isCredential?: boolean;
  /** One of many in a table. Where that is narrow, the button is there only while the row is used, so that the text can be read. */
  isInRow?: boolean;
}

/** In a row that is a `group/row`, of a pane that is a `@container`. */
const IN_ROW_BUTTON =
  '@max-lg:group-[:not(:hover,:focus-within)]/row:opacity-0 aria-expanded:opacity-100!';
const IN_ROW_TEXT = 'pr-9 @max-lg:group-[:not(:hover,:focus-within)]/row:pr-2';

/** A text box with a button in it that lists the variables, and writes `{{name}}` for the one that is chosen. */
export function VariableInput({
  value,
  onText,
  suggestions = [],
  isCredential = false,
  isInRow = false,
  refusesSecrets,
  ownName,
  className = '',
  onFocus,
  onBlur,
  ...props
}: VariableInputProps) {
  const offered = useContext(Offered);
  const box = useRef<TextBox>(null);
  /** What was selected when the box lost the focus. */
  const selection = useRef<{ start: number; end: number }>(undefined);
  /** Where the cursor goes once the text with the variable is in the box. */
  const cursor = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (cursor.current === undefined || !box.current) return;
    box.current.setSelectionRange(cursor.current, cursor.current);
  }, [value]);

  const pick = (name: string) => {
    const { length } = value;
    const { start, end } = isCredential
      ? { start: 0, end: length }
      : (selection.current ?? { start: length, end: length });
    const edited = withReference(value, name, {
      start: Math.min(start, length),
      end: Math.min(end, length)
    });
    cursor.current = edited.cursor;
    onText(edited.text);
  };
  const list = ({ places, toCapture, emptyNote, action }: OfferedVariables): PickList => {
    const sections = variableChoices(places, toCapture, { refusesSecrets, ownName });
    return { sections, action, note: hasOwnNames(sections) ? undefined : emptyNote };
  };

  const shared = {
    ...props,
    ref: box,
    value,
    className: `${className} ${offered ? (isInRow ? IN_ROW_TEXT : 'pr-9') : ''}`,
    onFocus: (event: FocusEvent<HTMLInputElement>) => {
      onFocus?.(event);
      if (cursor.current === undefined) return;
      // The focus comes back from the list of variables. The box's own list would lie over what was just written.
      event.preventDefault();
      box.current?.setSelectionRange(cursor.current, cursor.current);
      cursor.current = undefined;
    },
    onBlur: (event: FocusEvent<HTMLInputElement>) => {
      onBlur?.(event);
      const { selectionStart, selectionEnd } = event.currentTarget;
      if (selectionStart !== null && selectionEnd !== null) {
        selection.current = { start: selectionStart, end: selectionEnd };
      }
    },
    rightIcon: offered && (
      <PickButton
        label="Insert a variable"
        list={() => list(offered)}
        onPick={pick}
        focusAfterPick={box}
        className={`-mr-1.5 h-5! px-1! font-mono text-[10px]! ${isInRow ? IN_ROW_BUTTON : ''}`}
      >
        {'{{}}'}
      </PickButton>
    )
  };
  return suggestions.length > 0 ? (
    <SuggestInput {...shared} suggestions={suggestions} onValueChange={onText} />
  ) : (
    <Input {...shared} onChange={event => onText(event.target.value)} />
  );
}
