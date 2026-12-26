import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '@host/renderer/ui';
import { referenceAt, type VariableDetail } from './variableDetails';

const MAX_CARD_WIDTH = 320;
/** Kept free at both edges of the window. */
const MARGIN = 8;
/** The card lies over the sections, so it comes only for a pointer that rests on the variable, not for one on its way there. */
const OPEN_AFTER_MS = 300;
/** How far a hand that means to hold still may move the pointer meanwhile. */
const TREMBLE_PX = 4;
/** For the way from the text to the card. */
const CLOSE_AFTER_MS = 200;

export interface VariableCards {
  detailOf: (name: string) => VariableDetail;
  /** What stands behind the name, such as "Staging". */
  placeOf: (detail: VariableDetail) => string;
  /** Goes to where the value can be changed. `undefined` when that is nowhere. */
  openerOf: (detail: VariableDetail) => (() => void) | undefined;
}

interface ShownVariable {
  /** The text it was found in: another text has it elsewhere. */
  text: string;
  name: string;
  left: number;
  right: number;
  bottom: number;
}

/** The text of a field cannot be asked where a letter is, so it is measured in the field's own font. */
function find(input: HTMLInputElement, text: string, clientX: number): ShownVariable | undefined {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return undefined;
  const style = getComputedStyle(input);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const box = input.getBoundingClientRect();
  const first = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
  const last = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
  if (clientX < first || clientX > last) return undefined;
  const start = first - input.scrollLeft;
  const found = referenceAt(text, clientX - start, part => context.measureText(part).width);
  if (!found) return undefined;
  const left = start + found.left;
  return {
    text,
    name: found.name,
    left: Math.max(left, first),
    right: Math.min(left + found.width, last),
    bottom: box.bottom
  };
}

/**
 * Says of the `{{variable}}` the pointer rests on what it stands for, in a card beneath it. Nothing lies over the text, so a
 * click there places the cursor as in any field.
 */
export function useVariableCard(text: string, { detailOf, placeOf, openerOf }: VariableCards) {
  const [found, setFound] = useState<ShownVariable>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const shown = found?.text === text ? found : undefined;
  const isShown = shown !== undefined;
  /** Where the pointer came to rest, while the card waits to open. */
  const rest = useRef<{ name: string; left: number; x: number; y: number }>(undefined);

  const stay = () => {
    clearTimeout(timer.current);
    rest.current = undefined;
  };
  const close = () => {
    stay();
    setFound(undefined);
  };
  const closeSoon = () => {
    stay();
    timer.current = setTimeout(() => setFound(undefined), CLOSE_AFTER_MS);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (!isShown) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFound(undefined);
    };
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [isShown]);

  /** For a pressed button: text is being selected, and one that is shown stays as it is. */
  const doNotOpen = () => {
    if (!isShown) stay();
  };
  const handleMouseMove = (event: MouseEvent<HTMLInputElement>) => {
    if (event.buttons !== 0) {
      doNotOpen();
      return;
    }
    const next = find(event.currentTarget, text, event.clientX);
    if (!next) {
      closeSoon();
      return;
    }
    if (!isShown) {
      const { clientX: x, clientY: y } = event;
      const { name, left } = next;
      const from = rest.current;
      const isResting =
        from?.name === name &&
        from.left === left &&
        Math.hypot(x - from.x, y - from.y) <= TREMBLE_PX;
      if (isResting) return;
      stay();
      rest.current = { name, left, x, y };
      timer.current = setTimeout(() => {
        rest.current = undefined;
        setFound(next);
      }, OPEN_AFTER_MS);
      return;
    }
    stay();
    if (next.name !== shown?.name || next.left !== shown.left) setFound(next);
  };

  let card: ReactNode = null;
  if (shown) {
    const detail = detailOf(shown.name);
    const open = openerOf(detail);
    const content = (
      <span className="flex min-w-0 flex-col gap-0.5 text-left text-xs">
        <span
          className={
            detail.isValue
              ? 'text-text-primary line-clamp-3 font-mono break-all whitespace-normal'
              : detail.origin === 'nowhere'
                ? 'text-error whitespace-normal'
                : 'text-text-secondary whitespace-normal'
          }
        >
          {detail.text}
        </span>
        <span className="text-text-muted truncate">
          <span className="font-mono">{shown.name}</span> · {placeOf(detail)}
        </span>
      </span>
    );
    card = createPortal(
      <>
        <div
          aria-hidden
          data-testid="http-variable-underline"
          className={`pointer-events-none fixed z-50 h-px ${detail.origin === 'nowhere' ? 'bg-error' : 'bg-accent'}`}
          style={{ left: shown.left, width: shown.right - shown.left, top: shown.bottom - 5 }}
        />
        <div
          className="bg-bg-elevated border-border fixed z-50 flex w-max rounded-md border shadow-md"
          style={{
            left: shown.left,
            top: shown.bottom + 2,
            maxWidth: MAX_CARD_WIDTH,
            // 100% is its own width: near the right edge it moves aside by what it lacks, but not over the left one.
            transform: `translateX(max(${MARGIN - shown.left}px, min(0px, calc(100vw - ${shown.left + MARGIN}px - 100%))))`
          }}
          data-testid="http-variable-card"
          onMouseEnter={stay}
          onMouseLeave={closeSoon}
        >
          {open ? (
            <Button
              variant="ghost"
              className="h-auto! min-w-0 justify-start px-2.5 py-1.5"
              onClick={() => {
                close();
                open();
              }}
            >
              {content}
            </Button>
          ) : (
            <div className="min-w-0 px-2.5 py-1.5">{content}</div>
          )}
        </div>
      </>,
      document.body
    );
  }
  return {
    card,
    handlers: {
      onMouseMove: handleMouseMove,
      onMouseDown: doNotOpen,
      onMouseLeave: closeSoon,
      onScroll: close
    }
  };
}
