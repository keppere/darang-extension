import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

const MIN = 0.15;
const MAX = 0.85;
const STEP = 0.05;

const LAYOUTS = {
  column: {
    box: 'flex-col',
    divider: 'h-1 cursor-row-resize',
    orientation: 'horizontal',
    less: 'ArrowUp',
    more: 'ArrowDown'
  },
  row: {
    box: 'flex-row',
    divider: 'w-1 cursor-col-resize',
    orientation: 'vertical',
    less: 'ArrowLeft',
    more: 'ArrowRight'
  }
} as const;

export interface SplitViewProps {
  label: string;
  first: ReactNode;
  second: ReactNode;
  /** `column`: above each other. */
  direction?: keyof typeof LAYOUTS;
  /** Of the first pane, from 0 to 1. */
  initialShare?: number;
}

/** Two panes with a divider for the mouse and the arrow keys. */
export function SplitView({
  label,
  first,
  second,
  direction = 'column',
  initialShare = 0.5
}: SplitViewProps) {
  const layout = LAYOUTS[direction];
  const box = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(initialShare);
  const resize = (next: number) => setShare(Math.min(MAX, Math.max(MIN, next)));

  const handlePointerMove = (event: PointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !box.current) return;
    const { left, top, width, height } = box.current.getBoundingClientRect();
    const [at, length] =
      direction === 'row' ? [event.clientX - left, width] : [event.clientY - top, height];
    if (length > 0) resize(at / length);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== layout.less && event.key !== layout.more) return;
    event.preventDefault();
    resize(share + (event.key === layout.more ? STEP : -STEP));
  };
  return (
    <div ref={box} className={`flex min-h-0 min-w-0 flex-1 ${layout.box}`}>
      <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: `${share} 1 0%` }}>
        {first}
      </div>
      <div
        role="separator"
        aria-orientation={layout.orientation}
        aria-label={label}
        tabIndex={0}
        aria-valuenow={Math.round(share * 100)}
        aria-valuemin={MIN * 100}
        aria-valuemax={MAX * 100}
        className={`bg-border hover:bg-accent focus-visible:bg-accent shrink-0 focus:outline-none ${layout.divider}`}
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={handlePointerMove}
        onKeyDown={handleKeyDown}
      />
      <div className="flex min-h-0 min-w-0 flex-col" style={{ flex: `${1 - share} 1 0%` }}>
        {second}
      </div>
    </div>
  );
}
