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
import type { Stretch } from '@ext/http/shared/headers';
import { emptyReason, variableChoices, withReference, type ChoiceLimits } from './variableChoices';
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
  /**
   * What a variable replaces when the cursor is at a place, whatever is selected: half a credential and a variable are none. Without it
   * the variable goes in at the cursor.
   */
  replacedAt?: (cursor: number) => Stretch | undefined;
  /** One of many in a table. Where that is narrow, the button is there only while the row is used, so that the text can be read. */
  isInRow?: boolean;
}

/** In a row that is a `group/row`, of a pane that is a `@container`. While its list is open, the focus is outside the row. */
const IN_ROW_BUTTON =
  '@max-lg:group-[:not(:hover,:focus-within,:has([aria-expanded=true]))]/row:opacity-0';
const IN_ROW_TEXT =
  'pr-9 @max-lg:group-[:not(:hover,:focus-within,:has([aria-expanded=true]))]/row:pr-2';
/** Said over a list that has only what is always there. */
const EMPTY_NOTES = {
  refused: 'A secret or a captured value cannot be used in this box.',
  'only-itself': 'There is nothing else to use here: a variable cannot be made of itself.'
};

/** A text box with a button in it that lists the variables, and writes `{{name}}` for the one that is chosen. */
export function VariableInput({
  value,
  onText,
  suggestions = [],
  replacedAt,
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
  const selection = useRef<Stretch>(undefined);
  /** Where the cursor goes once the text with the variable is in the box. */
  const cursor = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (cursor.current === undefined || !box.current) return;
    box.current.setSelectionRange(cursor.current, cursor.current);
  }, [value]);

  const pick = (name: string) => {
    const { length } = value;
    const { start, end } = selection.current ?? { start: length, end: length };
    const selected = { start: Math.min(start, length), end: Math.min(end, length) };
    const edited = withReference(value, name, replacedAt?.(selected.start) ?? selected);
    cursor.current = edited.cursor;
    onText(edited.text);
  };
  const list = ({ places, toCapture, emptyNote, action }: OfferedVariables): PickList => {
    const limits = { refusesSecrets, ownName };
    const reason = emptyReason(places, toCapture, limits);
    const note = reason === 'none' ? emptyNote : reason && EMPTY_NOTES[reason];
    return { sections: variableChoices(places, toCapture, limits), action, note };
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
