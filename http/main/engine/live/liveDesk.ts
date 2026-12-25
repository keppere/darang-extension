import type { MarkedText } from '@ext/http/shared/markedText';
import type { SecretValue } from '@ext/http/shared/environment';
import {
  LIVE_LIMITS,
  type LivePage,
  type LiveState,
  type LiveText
} from '@ext/http/shared/live.types';
import type { HttpAsk } from '@ext/http/shared/send.types';
import { LiveLog } from './liveLog';

/** Each one holds a connection and a log. */
const MAX_OPEN = 20;
export const TOO_MANY_OPEN = `${MAX_OPEN} live connections are open already. Stop one of them first.`;
/** How long changes are collected before the window hears of them. */
const NOTICE_MS = 100;

/** What became of a message to a WebSocket. */
export type SocketSent =
  /** `origin` is where secrets went that had to be allowed, unless it holds one itself. */
  { kind: 'sent'; origin?: string } | { kind: 'ask'; ask: HttpAsk };

export interface SocketMessageOptions {
  /** Those the message was filled with, to find them in what the server answers. */
  secrets: readonly SecretValue[];
  /** Names of those the user agreed to send there. */
  allowedSecrets: readonly string[];
}

export interface LiveControls {
  /** Ends the connection well: what came so far is the reply. */
  stop(): void;
  /** Absent for an event stream. */
  send?(message: MarkedText, options: SocketMessageOptions): SocketSent;
}

export interface LiveNotice extends LiveState {
  /** The send it belongs to, which also names its log. */
  liveId: string;
  nextId: number;
}

interface Live {
  log: LiveLog;
  /** `undefined` once it ended. */
  controls: LiveControls | undefined;
  replyId?: string;
}

/** The live connections of the engine, and the logs of those whose reply is still shown. */
export class LiveDesk {
  private readonly all = new Map<string, Live>();

  constructor(private readonly tell: (notice: LiveNotice) => void) {}

  get isFull(): boolean {
    return [...this.all.values()].filter(live => live.controls).length >= MAX_OPEN;
  }

  /** Throws when there are too many. */
  open(liveId: string, state: LiveState, controls: LiveControls): LiveLog {
    if (this.isFull) {
      throw new Error(TOO_MANY_OPEN);
    }
    let isTold = false;
    const tellSoon = (): void => {
      if (isTold) return;
      isTold = true;
      setTimeout(() => {
        isTold = false;
        // The outcome of the send tells of the end.
        if (this.all.get(liveId)?.controls) this.tell({ liveId, ...state, nextId: log.nextId });
        this.makeRoom();
      }, NOTICE_MS);
    };
    const log = new LiveLog(tellSoon);
    this.all.set(liveId, { log, controls });
    this.tell({ liveId, ...state, nextId: 1 });
    return log;
  }

  /** The oldest logs of ended connections go first. The open ones have their own limit. */
  private makeRoom(): void {
    let size = [...this.all.values()].reduce((sum, { log }) => sum + log.size, 0);
    for (const [liveId, { log, controls }] of this.all) {
      if (size <= LIVE_LIMITS.allCharacters) return;
      if (controls) continue;
      size -= log.size;
      this.all.delete(liveId);
    }
  }

  /** Hides values that were captured from a reply in its log too. */
  hide(replyId: string, hide: (text: string) => string): void {
    for (const live of this.all.values()) if (live.replyId === replyId) live.log.hide(hide);
  }

  /** The log stays as long as the reply does. */
  end(liveId: string, replyId: string): void {
    const live = this.all.get(liveId);
    if (!live) return;
    this.all.set(liveId, { log: live.log, controls: undefined, replyId });
    this.makeRoom();
  }

  /** For one that ended without a reply. */
  drop(liveId: string): void {
    this.all.delete(liveId);
  }

  forgetReplies(replyIds: readonly string[]): void {
    for (const [liveId, { replyId }] of this.all) {
      if (replyId !== undefined && replyIds.includes(replyId)) this.all.delete(liveId);
    }
  }

  stop(liveId: string): void {
    this.all.get(liveId)?.controls?.stop();
  }

  send(liveId: string, message: MarkedText, options: SocketMessageOptions): SocketSent {
    const send = this.all.get(liveId)?.controls?.send;
    if (!send) throw new Error('The connection has ended.');
    return send(message, options);
  }

  read(liveId: string, from: number): LivePage {
    return this.logOf(liveId).read(from);
  }

  readText(liveId: string, entryId: number): LiveText | undefined {
    return this.logOf(liveId).readText(entryId);
  }

  private logOf(liveId: string): LiveLog {
    const live = this.all.get(liveId);
    if (!live) throw new Error('The log of this connection is gone. Connect again.');
    return live.log;
  }
}
