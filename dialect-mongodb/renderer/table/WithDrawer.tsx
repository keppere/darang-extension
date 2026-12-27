import { useCallback, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ResultDrawer } from '@host/renderer/ui';

const WIDTH = 520;
/** Its share of a narrow tab: the table beside it stays in reach. */
const SHARE = 0.6;

export interface DrawerContent {
  readonly title: ReactNode;
  readonly body: ReactNode;
}

interface WithDrawerProps {
  /** The details of a row; absent while none are open. */
  readonly drawer: DrawerContent | undefined;
  readonly onClose: () => void;
  /** The table, with its footer at the bottom unless `hasFooter` is false. */
  readonly children: ReactNode;
  readonly hasFooter?: boolean;
}

/** A table and, over its right side, the details of one of its rows. */
export function WithDrawer({ drawer, onClose, children, hasFooter = true }: WithDrawerProps) {
  const [width, setWidth] = useState(WIDTH);
  const isEscapeTaken = useRef(false);
  const measure = useCallback((element: HTMLElement | null) => {
    if (!element) return undefined;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      // A tab that is not shown has no width.
      if (contentRect.width === 0) return;
      setWidth(Math.min(WIDTH, Math.round(contentRect.width * SHARE)));
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  /** An Escape that closes a menu, a dialog or an open cell is not for the drawer, which hears every one. */
  const noteEscape = ({ key, target, currentTarget }: KeyboardEvent<HTMLElement>) => {
    if (key !== 'Escape' || !(target instanceof HTMLElement)) return;
    isEscapeTaken.current =
      !currentTarget.contains(target) ||
      target.closest('[data-keeps-escape], .abc-grid-cell-editing') !== null;
  };
  const closeOnEscape = useCallback(() => {
    if (!isEscapeTaken.current) onClose();
    isEscapeTaken.current = false;
  }, [onClose]);
  return (
    <div
      ref={measure}
      className="relative flex min-h-0 flex-1 flex-col"
      onKeyDownCapture={noteEscape}
    >
      {children}
      <ResultDrawer
        isOpen={drawer !== undefined}
        onClose={closeOnEscape}
        width={width}
        bottomOffset={hasFooter ? undefined : 0}
      >
        <div
          data-testid="mongo-drawer"
          role="complementary"
          className="flex min-h-0 flex-1 flex-col"
        >
          <ResultDrawer.Header onClose={onClose}>{drawer?.title}</ResultDrawer.Header>
          {drawer?.body}
        </div>
      </ResultDrawer>
    </div>
  );
}
