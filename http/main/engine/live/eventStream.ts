/** An event of a `text/event-stream` body. */
export interface StreamEvent {
  /** Its name. `message` when the server gave none. */
  event: string;
  data: string;
  /** More data came than is kept. */
  isCut: boolean;
  lastEventId: string;
}

const MAX_LINE = 1024 * 1024;
/** Of an event's name and its id, which are only shown. */
const MAX_NAME = 4096;

/** Reads the events out of a body, however it is cut into chunks. */
export class EventStreamReader {
  private readonly decoder = new TextDecoder('utf-8');
  private line = '';
  /** The last chunk ended with a CR: an LF after it belongs to it. */
  private endedWithCr = false;
  private event = '';
  private data: string[] = [];
  private dataLength = 0;
  private isLineCut = false;
  private isCut = false;
  private lastEventId = '';
  /** How long the server wants a client to wait before it connects again, in milliseconds. */
  retry: number | undefined;

  /** Characters kept of one event's data. */
  constructor(private readonly maxData: number) {}

  *read(chunk: Uint8Array): Generator<StreamEvent> {
    let text = this.decoder.decode(chunk, { stream: true });
    if (text === '') return;
    if (this.endedWithCr && text.startsWith('\n')) text = text.slice(1);
    this.endedWithCr = text.endsWith('\r');
    let start = 0;
    for (const { index, 0: end } of text.matchAll(/\r\n|\r|\n/g)) {
      this.extend(text.slice(start, index));
      start = index + end.length;
      const { line } = this;
      this.line = '';
      const event = line === '' ? this.dispatch() : this.take(line);
      this.isLineCut = false;
      if (event) yield event;
    }
    this.extend(text.slice(start));
  }

  private extend(text: string): void {
    const room = MAX_LINE - this.line.length;
    if (text.length > room) this.isLineCut = true;
    if (room > 0) this.line += text.slice(0, room);
  }

  private take(line: string): undefined {
    const colon = line.indexOf(':');
    if (colon === 0) return;
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
    if (field === 'event') this.event = value.slice(0, MAX_NAME);
    else if (field === 'data') this.addData(value);
    else if (field === 'id' && !value.includes('\0')) this.lastEventId = value.slice(0, MAX_NAME);
    else if (field === 'retry' && /^\d{1,9}$/.test(value)) this.retry = Number(value);
  }

  private addData(value: string): void {
    const room = this.maxData - this.dataLength;
    if (this.isLineCut || room <= 0 || value.length > room) this.isCut = true;
    if (room <= 0) return;
    this.data.push(value.slice(0, room));
    // With the line end between two of them, so that empty lines count as well.
    this.dataLength += value.length + 1;
  }

  /** At an empty line. One without data is no event. */
  private dispatch(): StreamEvent | undefined {
    const { data, isCut, lastEventId } = this;
    const event = this.event || 'message';
    this.event = '';
    this.data = [];
    this.dataLength = 0;
    this.isCut = false;
    return data.length === 0 ? undefined : { event, data: data.join('\n'), isCut, lastEventId };
  }
}
