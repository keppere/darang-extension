import { clamp } from '@shared/utils/math';
import {
  LIVE_LIMITS,
  type LiveEntry,
  type LivePage,
  type LiveText
} from '@ext/http/shared/live.types';

export type NewLiveEntry = Pick<LiveEntry, 'from' | 'kind' | 'size' | 'event' | 'eventId'> & {
  /** Masked already. */
  text: string;
  /** `text` is only the start of it. */
  isCut?: boolean;
};

/** An event's name and its id: short, and a server can repeat them with each event. */
const MAX_NAME = 500;

const sizeOf = ({ text, shown: { event = '', eventId = '' } }: KeptEntry): number =>
  text.length + event.length + eventId.length;

interface KeptEntry extends LiveText {
  shown: LiveEntry;
}

/** The last entries of one live connection, within limits: the oldest make room. */
export class LiveLog {
  private readonly entries = new Map<number, KeptEntry>();
  private characters = 0;
  private firstId = 1;
  private next = 1;

  constructor(
    private readonly onChange: () => void,
    private readonly limits: { entries: number; characters: number } = LIVE_LIMITS
  ) {}

  add({ text, isCut = false, event, eventId, ...entry }: NewLiveEntry): void {
    const kept = text.slice(0, LIVE_LIMITS.text);
    const isShortened = isCut || kept.length < text.length;
    const id = this.next;
    this.next += 1;
    const preview = kept.slice(0, LIVE_LIMITS.preview);
    const added: KeptEntry = {
      text: kept,
      isCut: isShortened,
      shown: {
        ...entry,
        event: event?.slice(0, MAX_NAME),
        eventId: eventId?.slice(0, MAX_NAME),
        id,
        at: Date.now(),
        preview,
        hasMore: isShortened || preview.length < kept.length
      }
    };
    this.entries.set(id, added);
    this.characters += sizeOf(added);
    while (this.entries.size > this.limits.entries || this.characters > this.limits.characters) {
      if (this.entries.size === 1) break;
      const oldest = this.entries.get(this.firstId);
      if (oldest) this.characters -= sizeOf(oldest);
      this.entries.delete(this.firstId);
      this.firstId += 1;
    }
    this.onChange();
  }

  /** The id the next entry gets. */
  get nextId(): number {
    return this.next;
  }

  get size(): number {
    return this.characters;
  }

  /** Hides what became a secret after it was logged. */
  hide(hide: (text: string) => string): void {
    this.characters = 0;
    for (const entry of this.entries.values()) {
      const { shown } = entry;
      entry.text = hide(entry.text).slice(0, LIVE_LIMITS.text);
      shown.preview = entry.text.slice(0, LIVE_LIMITS.preview);
      shown.event = shown.event && hide(shown.event);
      shown.eventId = shown.eventId && hide(shown.eventId);
      this.characters += sizeOf(entry);
    }
  }

  /** The entries from `from` on, or from the first that is left. */
  read(from: number): LivePage {
    const { firstId, next: nextId } = this;
    const start = clamp(Math.trunc(from) || 0, firstId, nextId);
    const entries: LiveEntry[] = [];
    for (let id = start; id < nextId && entries.length < LIVE_LIMITS.page; id += 1) {
      const entry = this.entries.get(id);
      if (entry) entries.push(entry.shown);
    }
    return { entries, nextId, firstId };
  }

  /** `undefined` when it made room for later ones. */
  readText(id: number): LiveText | undefined {
    const entry = this.entries.get(id);
    return entry && { text: entry.text, isCut: entry.isCut };
  }
}
