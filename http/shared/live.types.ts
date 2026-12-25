/** What a live connection shows: an event stream while it arrives, or a WebSocket. Secrets are masked in all of it. */

/** One line of the log. */
export interface LiveEntry {
  /** Counts up from 1 in each log. */
  id: number;
  /** Milliseconds since 1970. */
  at: number;
  /** `connection` tells what became of the connection itself. */
  from: 'server' | 'user' | 'connection';
  /** The bytes of a binary message are shown as hex. */
  kind: 'text' | 'binary';
  /** Its start. */
  preview: string;
  /** In bytes, as it was sent. */
  size: number;
  /** There is more than `preview`. */
  hasMore: boolean;
  /** Of an event stream: what kind of event it is, unless it is a plain message. */
  event?: string;
  /** Of an event stream: where a client would go on after it. */
  eventId?: string;
}

/** The kept text of one entry. */
export interface LiveText {
  text: string;
  /** Only its start was kept. */
  isCut: boolean;
}

export interface LivePage {
  entries: LiveEntry[];
  /** The id the next entry gets. */
  nextId: number;
  /** The first entry that is still there. Earlier ones were dropped to make room. */
  firstId: number;
}

export const LIVE_LIMITS = {
  entries: 5000,
  /** Characters of all entries together. */
  characters: 20_000_000,
  /** Characters kept of one entry. */
  text: 256 * 1024,
  preview: 2000,
  /** Entries of one page. */
  page: 200,
  /** Bytes of one message, either way. */
  message: 16 * 1024 * 1024
} as const;
