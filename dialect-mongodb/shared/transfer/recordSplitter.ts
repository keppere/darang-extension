// ──────────────────────────────────────────────
// recordSplitter.ts: cuts a file, chunk by chunk, into its records with their line numbers: the lines of an EJSON lines
// file, objects written over several lines, the items of a JSON array, the records of a CSV file. It works on bytes and keeps only the record it is in, so
// that a file of any size takes little memory. Whether a record is a document is for its reader to say.
// ──────────────────────────────────────────────

/** A 16 MB document can take about six times that as text. */
export const MAX_RECORD_BYTES = 128 * 1024 * 1024;

export type FileRecord =
  | { readonly line: number; readonly text: string }
  /** It cannot be read, but the ones after it can. */
  | { readonly line: number; readonly problem: string };

/** The file cannot be read any further. */
export class TransferFileError extends Error {
  readonly code = 'MONGO_FILE';
}

export interface RecordSplitter {
  push(chunk: Uint8Array): FileRecord[];
  /** The last record, if the file ended without closing it. Throws when the file breaks off inside something. */
  end(): FileRecord[];
}

export type FileShape =
  | { readonly kind: 'lines' | 'objects' | 'array' }
  | { readonly kind: 'csv'; readonly delimiter: string };

const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const TAB = 0x09;
const QUOTE = 0x22;
const COMMA = 0x2c;
const BACKSLASH = 0x5c;
const OPEN_BRACKET = 0x5b;
const CLOSE_BRACKET = 0x5d;
const OPEN_BRACE = 0x7b;
const CLOSE_BRACE = 0x7d;

const isSpace = (byte: number) => byte === SPACE || byte === LF || byte === CR || byte === TAB;

/** The bytes of the current record, across chunks. */
class RecordBytes {
  private parts: Uint8Array[] = [];
  private length = 0;
  private isTooLong = false;

  constructor(private readonly maxBytes: number) {}

  add(part: Uint8Array): void {
    this.length += part.length;
    if (this.length > this.maxBytes) {
      this.isTooLong = true;
      this.parts = [];
    } else if (part.length > 0) {
      // A copy: the caller may read the next chunk into the same buffer.
      this.parts.push(part.slice());
    }
  }

  take(line: number): FileRecord {
    const { parts, length, isTooLong } = this;
    this.parts = [];
    this.length = 0;
    this.isTooLong = false;
    if (isTooLong) {
      const limit = Math.floor(this.maxBytes / (1024 * 1024));
      return { line, problem: `It is longer than ${limit} MB, too long for one document.` };
    }
    const bytes = parts.length === 1 ? parts[0] : new Uint8Array(length);
    if (parts.length !== 1) {
      let at = 0;
      for (const part of parts) {
        bytes.set(part, at);
        at += part.length;
      }
    }
    try {
      return {
        line,
        text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      };
    } catch {
      return { line, problem: 'It holds bytes that are not UTF-8 text.' };
    }
  }
}

const STRAY_TEXT = 'A document in { } is expected here.';

const isBlank = (record: FileRecord) => 'text' in record && record.text.trim() === '';

class LineSplitter implements RecordSplitter {
  private readonly bytes: RecordBytes;
  private line = 1;

  constructor(maxBytes: number) {
    this.bytes = new RecordBytes(maxBytes);
  }

  push(chunk: Uint8Array): FileRecord[] {
    const records: FileRecord[] = [];
    let start = 0;
    for (let at = chunk.indexOf(LF); at !== -1; at = chunk.indexOf(LF, start)) {
      this.bytes.add(chunk.subarray(start, at));
      this.close(records);
      this.line++;
      start = at + 1;
    }
    this.bytes.add(chunk.subarray(start));
    return records;
  }

  end(): FileRecord[] {
    const records: FileRecord[] = [];
    this.close(records);
    return records;
  }

  private close(records: FileRecord[]): void {
    const record = this.bytes.take(this.line);
    if (!isBlank(record)) records.push(record);
  }
}

/** Where a byte of JSON text is: in a string, and inside how many brackets. */
class JsonNesting {
  depth = 0;
  isInString = false;
  private isEscaped = false;

  get isOutside(): boolean {
    return this.depth === 0 && !this.isInString;
  }

  follow(byte: number): void {
    if (this.isInString) {
      if (this.isEscaped) this.isEscaped = false;
      else if (byte === BACKSLASH) this.isEscaped = true;
      else if (byte === QUOTE) this.isInString = false;
    } else if (byte === QUOTE) this.isInString = true;
    else if (byte === OPEN_BRACE || byte === OPEN_BRACKET) this.depth++;
    else if ((byte === CLOSE_BRACE || byte === CLOSE_BRACKET) && this.depth > 0) this.depth--;
  }
}

/**
 * Whether the first object of a file goes on after its line. A line that only breaks off has another document below it,
 * not the rest of its own.
 */
export function startsOverLines(head: string): boolean {
  const lines = head.split('\n').filter(line => line.trim() !== '');
  if (lines.length < 2 || !lines[0].trimStart().startsWith('{')) return false;
  const nesting = new JsonNesting();
  for (const byte of new TextEncoder().encode(lines[0])) nesting.follow(byte);
  return nesting.depth > 0 && !nesting.isInString && !lines[1].startsWith('{');
}

/** Objects one after the other, each over as many lines as it likes: what `mongosh` and `jq` print. */
class ObjectSplitter implements RecordSplitter {
  private readonly bytes: RecordBytes;
  private readonly nesting = new JsonNesting();
  private line = 1;
  private place: 'between' | 'object' | 'stray' = 'between';
  private objectLine = 1;

  constructor(maxBytes: number) {
    this.bytes = new RecordBytes(maxBytes);
  }

  push(chunk: Uint8Array): FileRecord[] {
    const records: FileRecord[] = [];
    let start = 0;
    for (let at = 0; at < chunk.length; at++) {
      const byte = chunk[at];
      if (this.place === 'between' && !isSpace(byte)) {
        this.place = byte === OPEN_BRACE ? 'object' : 'stray';
        if (this.place === 'stray') records.push({ line: this.line, problem: STRAY_TEXT });
        this.objectLine = this.line;
        start = at;
      }
      if (this.place === 'object') {
        this.nesting.follow(byte);
        if (this.nesting.isOutside) {
          this.bytes.add(chunk.subarray(start, at + 1));
          records.push(this.bytes.take(this.objectLine));
          this.place = 'between';
        }
      }
      if (byte === LF) {
        this.line++;
        // What is wrong on one line says nothing about the next.
        if (this.place === 'stray') this.place = 'between';
      }
    }
    if (this.place === 'object') this.bytes.add(chunk.subarray(start));
    return records;
  }

  end(): FileRecord[] {
    if (this.place !== 'object') return [];
    throw new TransferFileError(
      `The file stops inside the document that starts at line ${this.objectLine}. A bracket or a quote may be missing.`
    );
  }
}

type ArrayPlace = 'before' | 'item' | 'after';

class ArraySplitter implements RecordSplitter {
  private readonly bytes: RecordBytes;
  private place: ArrayPlace = 'before';
  private line = 1;
  /** The line of the current item's first character, once there is one. */
  private itemLine: number | undefined;
  private readonly nesting = new JsonNesting();
  private hasComma = false;
  /** Kept for the next call, so that the records before it are not lost. */
  private failure: TransferFileError | undefined;

  constructor(maxBytes: number) {
    this.bytes = new RecordBytes(maxBytes);
  }

  push(chunk: Uint8Array): FileRecord[] {
    if (this.failure) throw this.failure;
    const records: FileRecord[] = [];
    /** Where the current item starts in this chunk; -1 when it has not. */
    let start = this.itemLine === undefined ? -1 : 0;
    for (let at = 0; at < chunk.length; at++) {
      const byte = chunk[at];
      if (this.place === 'item' && this.isInside(byte)) {
        if (this.itemLine === undefined && !isSpace(byte)) {
          this.itemLine = this.line;
          start = at;
        }
      } else if (this.place === 'item') {
        if (start !== -1) this.bytes.add(chunk.subarray(start, at));
        start = -1;
        this.closeItem(byte, records);
      } else if (!isSpace(byte)) {
        this.failure = this.outside(byte);
        if (this.failure) return records;
      }
      if (byte === LF) this.line++;
    }
    if (start !== -1) this.bytes.add(chunk.subarray(start));
    return records;
  }

  end(): FileRecord[] {
    if (this.failure) throw this.failure;
    if (this.place === 'before') throw new TransferFileError('There is no array in this file.');
    if (this.place === 'item') {
      const where =
        this.itemLine === undefined
          ? 'after its last document'
          : `inside the document that starts at line ${this.itemLine}`;
      throw new TransferFileError(`The array has no end: the file stops ${where}.`);
    }
    return [];
  }

  /** Follows strings and brackets. False for the comma or bracket that ends the item. */
  private isInside(byte: number): boolean {
    if (this.nesting.isOutside && (byte === COMMA || byte === CLOSE_BRACKET)) return false;
    this.nesting.follow(byte);
    return true;
  }

  private closeItem(byte: number, records: FileRecord[]): void {
    const isLast = byte === CLOSE_BRACKET;
    if (this.itemLine !== undefined) {
      records.push(this.bytes.take(this.itemLine));
    } else if (!isLast || this.hasComma) {
      records.push({ line: this.line, problem: 'A document is missing next to a comma.' });
    }
    this.itemLine = undefined;
    this.hasComma = true;
    if (isLast) this.place = 'after';
  }

  private outside(byte: number): TransferFileError | undefined {
    if (this.place === 'after') {
      return new TransferFileError(
        `There is more text after the end of the array, at line ${this.line}.`
      );
    }
    if (byte !== OPEN_BRACKET) {
      return new TransferFileError(`The array must start with [, but line ${this.line} does not.`);
    }
    this.place = 'item';
    return undefined;
  }
}

class CsvSplitter implements RecordSplitter {
  private readonly bytes: RecordBytes;
  private line = 1;
  private recordLine = 1;
  private quoteLine = 1;
  private isFieldStart = true;
  private isQuoted = false;
  /** The byte before closed a quoted cell; another quote opens it again, since a doubled quote stands for one. */
  private hasJustClosed = false;

  constructor(
    private readonly delimiter: number,
    maxBytes: number
  ) {
    this.bytes = new RecordBytes(maxBytes);
  }

  push(chunk: Uint8Array): FileRecord[] {
    const records: FileRecord[] = [];
    let start = 0;
    for (let at = 0; at < chunk.length; at++) {
      const byte = chunk[at];
      const { hasJustClosed } = this;
      this.hasJustClosed = false;
      if (this.isQuoted) {
        if (byte === LF) this.line++;
        if (byte !== QUOTE) continue;
        this.isQuoted = false;
        this.hasJustClosed = true;
      } else if (byte === LF) {
        this.bytes.add(chunk.subarray(start, at));
        start = at + 1;
        this.close(records);
        this.line++;
        this.recordLine = this.line;
        this.isFieldStart = true;
      } else if (byte === QUOTE && (this.isFieldStart || hasJustClosed)) {
        if (this.isFieldStart) this.quoteLine = this.line;
        this.isQuoted = true;
        this.isFieldStart = false;
      } else {
        this.isFieldStart = byte === this.delimiter;
      }
    }
    this.bytes.add(chunk.subarray(start));
    return records;
  }

  end(): FileRecord[] {
    if (this.isQuoted) {
      throw new TransferFileError(
        `The quoted text that starts at line ${this.quoteLine} has no closing quote.`
      );
    }
    const records: FileRecord[] = [];
    this.close(records);
    return records;
  }

  private close(records: FileRecord[]): void {
    const record = this.bytes.take(this.recordLine);
    if ('problem' in record) {
      records.push(record);
      return;
    }
    const text = record.text.endsWith('\r') ? record.text.slice(0, -1) : record.text;
    if (text !== '') records.push({ line: record.line, text });
  }
}

function splitterFor(shape: FileShape, maxBytes: number): RecordSplitter {
  switch (shape.kind) {
    case 'lines':
      return new LineSplitter(maxBytes);
    case 'objects':
      return new ObjectSplitter(maxBytes);
    case 'array':
      return new ArraySplitter(maxBytes);
    case 'csv':
      return new CsvSplitter(shape.delimiter.charCodeAt(0), maxBytes);
    default:
      return shape satisfies never;
  }
}

const UTF8_MARK = [0xef, 0xbb, 0xbf];

/** Text without its byte order mark. Throws for UTF-16, which would otherwise look like broken UTF-8 on every line. */
export function withoutByteOrderMark(head: Uint8Array): Uint8Array {
  if ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)) {
    throw new TransferFileError('The file is UTF-16 text. Save it as UTF-8 and try again.');
  }
  return UTF8_MARK.every((byte, at) => head[at] === byte) ? head.subarray(UTF8_MARK.length) : head;
}

/** Chunks may have any size; the mark at the start is dropped. */
export function createRecordSplitter(
  shape: FileShape,
  maxBytes: number = MAX_RECORD_BYTES
): RecordSplitter {
  const splitter = splitterFor(shape, maxBytes);
  let head: Uint8Array | undefined = new Uint8Array(0);
  const start = (bytes: Uint8Array) => {
    head = undefined;
    return splitter.push(withoutByteOrderMark(bytes));
  };
  return {
    push(chunk) {
      if (!head) return splitter.push(chunk);
      const joined = new Uint8Array(head.length + chunk.length);
      joined.set(head);
      joined.set(chunk, head.length);
      if (joined.length >= UTF8_MARK.length) return start(joined);
      head = joined;
      return [];
    },
    end() {
      return [...(head ? start(head) : []), ...splitter.end()];
    }
  };
}
