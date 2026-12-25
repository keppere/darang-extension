import { useEffect, useEffectEvent, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Info } from 'lucide-react';
import { Button } from '@host/renderer/ui';
import { formatBytesKB } from '@host/renderer/platform';
import { formatJson } from '@ext/http/shared/formatJson';
import type { LiveEntry, LivePage, LiveText } from '@ext/http/shared/live.types';
import { errorMessage } from '@shared/utils/errors';
import { httpApi } from '../http.api';
import { CopyButton } from '../response/CopyButton';
import {
  earlierPage,
  laterPage,
  liveEntriesReducer,
  nextToRead,
  NO_ENTRIES,
  type LiveEntries
} from './liveEntries';

const FROM = {
  server: { label: 'Received', icon: ArrowDown, color: 'text-status-success' },
  user: { label: 'Sent', icon: ArrowUp, color: 'text-status-running' },
  connection: { label: 'Connection', icon: Info, color: 'text-text-muted' }
} as const;

const TIME = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  fractionalSecondDigits: 3
});

const GONE = 'This message made room for later ones.';

async function readText(liveId: string, { id }: LiveEntry): Promise<LiveText> {
  const text = await httpApi.readLiveText(liveId, id);
  if (!text) throw new Error(GONE);
  return text;
}

function EntryText({ liveId, entry }: { liveId: string; entry: LiveEntry }) {
  const [whole, setWhole] = useState<LiveText>();
  const [error, setError] = useState<string>();
  const { hasMore, preview } = entry;
  useEffect(() => {
    if (!hasMore) return;
    let isCurrent = true;
    readText(liveId, entry).then(
      text => isCurrent && setWhole(text),
      (err: unknown) => isCurrent && setError(errorMessage(err))
    );
    return () => {
      isCurrent = false;
    };
  }, [liveId, entry, hasMore]);
  const text = whole?.text ?? preview;
  // Formatted, a text that was cut would lose the value it was cut in.
  const isWhole = whole ? !whole.isCut : !hasMore;
  return (
    <div className="border-border-subtle ml-6 border-l pl-3">
      {error !== undefined && (
        <p role="alert" className="text-error text-xs">
          {error}
        </p>
      )}
      <pre className="m-0 max-h-80 overflow-auto font-mono text-xs break-words whitespace-pre-wrap">
        {(entry.kind === 'text' && isWhole && formatJson(text)) || text}
      </pre>
      <div className="text-text-muted flex items-center gap-2 text-xs">
        <CopyButton
          label="Copy the message"
          // What is on screen can be gone from the log.
          read={async () => (hasMore && !whole ? (await readText(liveId, entry)).text : text)}
        />
        {entry.kind === 'binary' && 'Binary, shown as hex. '}
        {whole?.isCut && 'Only the start of this message was kept. '}
        {entry.eventId !== undefined && <span>Event id: {entry.eventId}</span>}
      </div>
    </div>
  );
}

interface EntryRowProps {
  liveId: string;
  entry: LiveEntry;
  isOpen: boolean;
  onToggle: () => void;
}

function EntryRow({ liveId, entry, isOpen, onToggle }: EntryRowProps) {
  const { label, icon: Icon, color } = FROM[entry.from];
  const isMessage = entry.from !== 'connection';
  const line = (
    <>
      <time
        className="text-text-muted shrink-0 font-mono"
        dateTime={new Date(entry.at).toISOString()}
      >
        {TIME.format(entry.at)}
      </time>
      <Icon size={12} className={`shrink-0 ${color}`} role="img" aria-label={label} />
      {entry.event !== undefined && (
        <span className="bg-bg-hover shrink-0 rounded px-1 font-mono">{entry.event}</span>
      )}
      <span
        className={`min-w-0 flex-1 truncate text-left ${isMessage ? 'font-mono' : 'text-text-secondary'}`}
      >
        {entry.preview.slice(0, 300)}
      </span>
      {isMessage && <span className="text-text-muted shrink-0">{formatBytesKB(entry.size)}</span>}
    </>
  );
  if (!isMessage) return <li className="flex items-center gap-2 px-2 py-1 pl-7 text-xs">{line}</li>;
  return (
    <li data-testid={`http-live-${entry.from}`}>
      <Button
        variant="ghost"
        size="sm"
        className="w-full justify-start! gap-2! px-2! text-xs"
        aria-expanded={isOpen}
        onClick={onToggle}
      >
        <ChevronRight size={12} className={`shrink-0 ${isOpen ? 'rotate-90' : ''}`} aria-hidden />
        {line}
      </Button>
      {isOpen && <EntryText liveId={liveId} entry={entry} />}
    </li>
  );
}

/** What is missing at the end of the view, if anything is. */
async function readEnd(
  liveId: string,
  state: LiveEntries,
  grownTo: number | undefined
): Promise<LivePage | undefined> {
  // Nobody tells how long the log of a connection that has ended is.
  const nextId = grownTo ?? (await httpApi.readLive(liveId, Number.MAX_SAFE_INTEGER)).nextId;
  const from = nextToRead(state, nextId);
  return from === undefined ? undefined : httpApi.readLive(liveId, from);
}

export interface LiveLogViewProps {
  /** Give it as the `key` too: another log starts anew. */
  liveId: string;
  /** The id the next entry of the log gets. Absent once the connection has ended. */
  nextId?: number;
}

/** The messages of a live connection. It follows the end of the log until the user looks at something above it. */
export function LiveLogView({ liveId, nextId: grownTo }: LiveLogViewProps) {
  const [state, dispatch] = useReducer(liveEntriesReducer, NO_ENTRIES);
  const [openId, setOpenId] = useState<number>();
  const listRef = useRef<HTMLDivElement>(null);
  /** The last read: what an earlier one brings or fails with is out of date once the user went elsewhere. */
  const latestRead = useRef(0);
  const { entries, isFollowing, error } = state;
  const nextId = Math.max(grownTo ?? 1, state.nextId);

  const startRead = () => {
    latestRead.current += 1;
    const own = latestRead.current;
    return () => latestRead.current === own;
  };
  const readOn = useEffectEvent(() => {
    const isLatest = startRead();
    readEnd(liveId, state, grownTo).then(
      // Also of a read that is not the last: a busy log would never show anything.
      page => page && dispatch({ type: 'arrived', page }),
      (err: unknown) => isLatest() && dispatch({ type: 'failed', message: errorMessage(err) })
    );
  });
  useEffect(() => {
    if (isFollowing) readOn();
  }, [liveId, grownTo, isFollowing]);
  // Before the browser paints: the rows that left at the top would else look like a scroll of the user.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list && isFollowing) list.scrollTop = list.scrollHeight;
  }, [entries, isFollowing]);

  const earlier = earlierPage(state);
  const later = laterPage(state, nextId);
  const goTo = (from: number) => {
    const isLatest = startRead();
    setOpenId(undefined);
    dispatch({ type: 'pause' });
    httpApi.readLive(liveId, from).then(
      page => {
        if (!isLatest()) return;
        dispatch({ type: 'went-back', page });
        listRef.current?.scrollTo({ top: 0 });
      },
      (err: unknown) => isLatest() && dispatch({ type: 'failed', message: errorMessage(err) })
    );
  };
  const follow = () => {
    startRead();
    dispatch({ type: 'follow' });
  };
  return (
    <div className="relative flex min-h-0 flex-1 flex-col" data-testid="http-live-log">
      {error !== undefined && (
        <p role="alert" className="text-error px-3 py-1 text-xs">
          {error}
        </p>
      )}
      <div
        ref={listRef}
        role="log"
        // Read out one by one, a busy connection would drown everything else.
        aria-live="off"
        aria-label="Messages"
        tabIndex={0}
        className="min-h-0 flex-1 overflow-auto pt-1 pb-10 [overflow-anchor:none]"
        onScroll={({ currentTarget: list }) => {
          const isAtEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 24;
          if (!isAtEnd) dispatch({ type: 'pause' });
          else if (later === undefined && openId === undefined) follow();
        }}
      >
        {earlier !== undefined && (
          <Button size="sm" variant="ghost" className="mx-auto" onClick={() => goTo(earlier)}>
            Show earlier messages
          </Button>
        )}
        <ol className="m-0 list-none p-0">
          {entries.map(entry => (
            <EntryRow
              key={entry.id}
              liveId={liveId}
              entry={entry}
              isOpen={entry.id === openId}
              onToggle={() => {
                setOpenId(entry.id === openId ? undefined : entry.id);
                dispatch({ type: 'pause' });
              }}
            />
          ))}
        </ol>
        {later !== undefined && !isFollowing && entries.length > 0 && (
          <Button size="sm" variant="ghost" className="mx-auto" onClick={() => goTo(later)}>
            Show later messages
          </Button>
        )}
      </div>
      {!isFollowing && (
        <Button
          size="sm"
          className="absolute right-4 bottom-2"
          icon={<ArrowDown size={12} />}
          data-testid="http-live-follow"
          onClick={() => {
            setOpenId(undefined);
            follow();
          }}
        >
          Latest
        </Button>
      )}
    </div>
  );
}
