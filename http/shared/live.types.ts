import type { HttpAsk } from './send.types';
import type { FillProblem } from './variables';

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
  characters: 10_000_000,
  /** Of all logs together. Those of connections that ended make room. */
  allCharacters: 50_000_000,
  /** Characters kept of one entry. */
  text: 256 * 1024,
  preview: 2000,
  /** Entries of one page. */
  page: 200,
  /** Bytes of one message, either way. */
  message: 16 * 1024 * 1024
} as const;

/** The reply of a send is there, and its checks now ask a database, which can take minutes. */
export interface HttpAskingDatabase {
  sendId: string;
  status: number;
}

/** What kind of connection it is, once it is open. */
export interface LiveState {
  kind: 'socket' | 'stream';
  /** The protocol the server of a WebSocket chose. */
  protocol?: string;
}

/** What became of a message to a WebSocket. */
export type HttpLiveSent =
  | { kind: 'sent' }
  /** Nothing was sent: these secrets may not go to this origin before the user agrees. */
  | { kind: 'ask'; ask: HttpAsk }
  | { kind: 'problems'; problems: FillProblem[] };

/** A message to the WebSocket of a running send. */
export interface HttpLiveMessage {
  liveId: string;
  /** With its `{{variables}}`. */
  text: string;
  /** The names in the question the user agreed to. */
  allowedSecrets?: string[];
  /** To add the origin to the environment's allowed ones. */
  shouldRemember?: boolean;
}

/** A live connection of a send that is open, or has something new in its log. */
export interface HttpLiveChange extends LiveState {
  sendId: string;
  liveId: string;
  /** The id the next entry of its log gets. */
  nextId: number;
}

/** The live part of a reply: its connection has ended, and its log is there until the reply is discarded. */
export interface LiveEnd extends LiveState {
  liveId: string;
  /** `loss` when neither side ended it as it should. */
  endedBy: 'server' | 'user' | 'loss';
  /** Of a WebSocket, if the server gave one. */
  code?: number;
  reason?: string;
  /** Of an event stream: how long the server wants a client to wait before it connects again, in milliseconds. */
  retryMs?: number;
}
