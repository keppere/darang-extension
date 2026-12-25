import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

const MIN = 0.15;
const MAX = 0.85;
const STEP = 0.05;

export interface SplitViewProps {
  label: string;
  top: ReactNode;
  bottom: ReactNode;
}

/** Two panes above each other, with a divider for the mouse and the arrow keys. */
export function SplitView({ label, top, bottom }: SplitViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(0.5);
  const resize = (next: number) => setShare(Math.min(MAX, Math.max(MIN, next)));

  const handlePointerMove = (event: PointerEvent) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId) || !box.current) return;
    const { top: start, height } = box.current.getBoundingClientRect();
    if (height > 0) resize((event.clientY - start) / height);
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    resize(share + (event.key === 'ArrowDown' ? STEP : -STEP));
  };
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-col" style={{ flex: `${share} 1 0%` }}>
        {top}
      </div>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label={label}
        tabIndex={0}
        aria-valuenow={Math.round(share * 100)}
        aria-valuemin={MIN * 100}
        aria-valuemax={MAX * 100}
        className="bg-border hover:bg-accent focus-visible:bg-accent h-1 shrink-0 cursor-row-resize focus:outline-none"
        onPointerDown={event => {
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={handlePointerMove}
        onKeyDown={handleKeyDown}
      />
      <div className="flex min-h-0 flex-col" style={{ flex: `${1 - share} 1 0%` }}>
        {bottom}
      </div>
    </div>
  );
}
