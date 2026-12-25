import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
  type UIEvent
} from 'react';
import { flushSync } from 'react-dom';
import type { BodyFormat } from '@ext/http/shared/bodyFormat';
import type { BodyMatch } from '@ext/http/shared/bodyRows';
import { clamp } from '@shared/utils/math';
import { pagesOfRows, rowOfPage } from './bodyIndex';
import { rowMarks } from './rowMarks';
import { rowSegments, type RowMark, type TokenKind } from './rowSegments';
import { scrollScale } from './scrollScale';
import { useBodyIndex } from './useBodyIndex';
import { useBodyPages } from './useBodyPages';

const ROW_PX = 18;
/** Until it is measured. */
const INITIAL_VIEW_PX = 400;
const OVERSCAN_ROWS = 5;
/** Where a found text is scrolled to: some rows below the top. */
const ROWS_ABOVE_MATCH = 4;
const WHEEL_LINE_PX = 40;

const TOKEN_CLASSES: Record<TokenKind, string> = {
  key: 'text-sql-function',
  string: 'text-sql-string',
  number: 'text-sql-number',
  word: 'text-sql-keyword',
  tag: 'text-sql-keyword',
  comment: 'text-sql-comment'
};
const MARK_CLASSES = {
  match: 'bg-warning-subtle',
  current: 'bg-warning text-text-on-warning'
};

interface RowProps {
  text: string;
  /** Not for a row that goes on with the line above it. */
  line?: number;
  format?: BodyFormat;
  marks?: readonly RowMark[];
  gutter: string;
}

const NO_MARKS: readonly RowMark[] = [];

function Row({ text, line, format, marks = NO_MARKS, gutter }: RowProps) {
  return (
    <div className="flex whitespace-pre" style={{ height: ROW_PX, lineHeight: `${ROW_PX}px` }}>
      <span
        aria-hidden
        className="bg-bg-base text-text-muted sticky left-0 shrink-0 pr-3 text-right select-none"
        style={{ width: gutter }}
      >
        {line}
      </span>
      <span data-testid="http-body-row">
        {rowSegments(text, format, marks).map((segment, i) => (
          <span
            key={i}
            data-mark={segment.mark}
            className={
              segment.mark === 'current'
                ? MARK_CLASSES.current
                : `${segment.token ? TOKEN_CLASSES[segment.token] : ''} ${segment.mark ? MARK_CLASSES.match : ''}`
            }
          >
            {segment.text}
          </span>
        ))}
      </span>
    </div>
  );
}

function useViewHeight(scroller: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(INITIAL_VIEW_PX);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      // Zero while its tab is hidden.
      if (element.clientHeight > 0) setHeight(element.clientHeight);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [scroller]);
  return height;
}

export interface BodyTextProps {
  /** A reply, or a view opened on one. For another, mount anew. */
  bodyId: string;
  label: string;
  format?: BodyFormat;
  matches: readonly BodyMatch[];
  current?: BodyMatch;
}

/** A text body of any size. Only the rows in view are drawn, and only the pages around them are here. */
export function BodyText({ bodyId, label, format, matches, current }: BodyTextProps) {
  const { index, error: indexError } = useBodyIndex(bodyId);
  const scroller = useRef<HTMLDivElement>(null);
  const viewHeight = useViewHeight(scroller);
  const [wantedTop, setTop] = useState(0);
  const ownScrollTop = useRef<number>(undefined);
  const scale = scrollScale(index.rows * ROW_PX, viewHeight);
  // A taller view reaches the end sooner.
  const top = Math.min(wantedTop, scale.maxTop);

  const first = Math.max(0, Math.floor(top / ROW_PX) - OVERSCAN_ROWS);
  const last = Math.min(index.rows, Math.ceil((top + viewHeight) / ROW_PX) + OVERSCAN_ROWS) - 1;
  const shown = index.rows === 0 ? [] : pagesOfRows(index, first, last);
  const { pages, error: pageError } = useBodyPages(bodyId, shown);

  const matchesByPage = useMemo(() => {
    const byPage = new Map<number, BodyMatch[]>();
    for (const match of matches) {
      const onPage = byPage.get(match.pageStart);
      if (onPage) onPage.push(match);
      else byPage.set(match.pageStart, [match]);
    }
    return byPage;
  }, [matches]);

  const placeScrollbar = (at: number) => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = scale.scrollTopOf(at);
    // The scrollbar's own steps are coarser than a row in a very long body: its event must not round `top`.
    ownScrollTop.current = element.scrollTop;
  };

  const scrollTo = (target: number) => {
    const next = clamp(target, 0, scale.maxTop);
    setTop(next);
    placeScrollbar(next);
  };

  const handleScroll = ({ currentTarget: { scrollTop } }: UIEvent) => {
    if (scrollTop === ownScrollTop.current) return;
    ownScrollTop.current = undefined;
    setTop(scale.topOf(scrollTop));
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const page = Math.max(ROW_PX, viewHeight - ROW_PX);
    const targets: Record<string, number> = {
      ArrowUp: top - ROW_PX,
      ArrowDown: top + ROW_PX,
      PageUp: top - page,
      PageDown: top + page,
      Home: 0,
      End: scale.maxTop
    };
    if (!(event.key in targets)) return;
    event.preventDefault();
    scrollTo(targets[event.key]);
  };

  const isScaled = scale.height < index.rows * ROW_PX;
  const handleWheel = useEffectEvent((event: WheelEvent) => {
    if (event.ctrlKey || event.shiftKey || event.deltaY === 0) return;
    event.preventDefault();
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_PX : 1;
    if (scroller.current) scroller.current.scrollLeft += event.deltaX * unit;
    scrollTo(top + event.deltaY * unit);
  });
  useEffect(() => {
    const element = scroller.current;
    if (!element || !isScaled) return;
    // Not through React, whose wheel listeners cannot prevent the scrolling.
    // At once, since the next step counts from where this one ends.
    const listener = (event: WheelEvent) => flushSync(() => handleWheel(event));
    element.addEventListener('wheel', listener, { passive: false });
    return () => element.removeEventListener('wheel', listener);
  }, [isScaled]);

  const keepScrollbar = useEffectEvent(() => placeScrollbar(top));
  useLayoutEffect(() => {
    // As more rows are found, the same row is at another place of the scrollbar.
    if (isScaled) keepScrollbar();
  }, [isScaled, scale.maxTop]);

  const currentRow = current && rowOfPage(index, current.pageStart, current.row);
  const showMatch = useEffectEvent((row: number) => {
    const at = row * ROW_PX;
    if (at < top || at + ROW_PX > top + viewHeight) scrollTo(at - ROWS_ABOVE_MATCH * ROW_PX);
  });
  useEffect(() => {
    if (currentRow === undefined) return;
    const frame = requestAnimationFrame(() => showMatch(currentRow));
    return () => cancelAnimationFrame(frame);
  }, [current, currentRow]);

  const error = indexError ?? pageError;
  if (error !== undefined) {
    return (
      <div role="alert" className="text-text-secondary p-4 text-xs">
        {error}
      </div>
    );
  }

  const gutter = `${String(index.lines).length + 2}ch`;
  return (
    <div
      ref={scroller}
      role="region"
      aria-label={label}
      aria-busy={!index.isComplete}
      // Scrolled from the keyboard.
      tabIndex={0}
      data-testid="http-body-text"
      data-rows={index.isComplete ? index.rows : undefined}
      className="bg-bg-base text-text-primary focus-visible:outline-border-focus relative min-h-0 flex-1 overflow-auto font-mono text-xs focus-visible:outline-1 focus-visible:-outline-offset-1"
      onScroll={handleScroll}
      onKeyDown={handleKeyDown}
    >
      <div
        // Wide characters and tabs take more than the one `ch` they are counted as.
        className="w-max"
        style={{
          height: scale.height,
          minWidth: `max(100%, calc(${gutter} + ${index.longestRow + 2}ch))`
        }}
      >
        <div
          className="sticky top-0 overflow-y-clip"
          style={{ height: Math.min(viewHeight, scale.height) }}
        >
          <div style={{ transform: `translateY(${first * ROW_PX - top}px)` }}>
            {shown.map(page => {
              const rows = pages.get(page.start);
              const from = Math.max(0, first - page.firstRow);
              const to = Math.min(page.rows, last + 1 - page.firstRow);
              if (!rows) return <div key={page.start} style={{ height: (to - from) * ROW_PX }} />;
              const marks = rowMarks(rows, matchesByPage.get(page.start) ?? [], current);
              return rows
                .slice(from, to)
                .map((row, i) => (
                  <Row
                    key={page.firstRow + from + i}
                    text={row.text}
                    line={row.isContinued ? undefined : page.linesBefore + row.line}
                    format={row.isContinued ? undefined : format}
                    marks={marks.get(from + i)}
                    gutter={gutter}
                  />
                ));
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
