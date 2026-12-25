import { randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
  type FileHandle
} from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { writeProblemText } from '@ext/http/shared/fileProblem';
import { formatBody, MAX_FORMATTED_BYTES } from '@ext/http/shared/bodyFormat';
import type { BodyIndexStep, BodySearchStep } from '@ext/http/shared/bodyRows';
import { filterJson, JsonPathError } from '@ext/http/shared/jsonPath';
import { tableOf, type HttpReplyTable } from '@ext/http/shared/replyTable';
import type { SecretValue } from '@ext/http/shared/environment';
import { plainText, withSpans } from '@ext/http/shared/markedText';
import { createSecretFinder } from '@ext/http/shared/secretFinder';
import { bestEffort } from '@shared/utils/async';
import type { Logger } from '@shared/utils/logger';
import type { HttpBodyPart, HttpBodyView, HttpOpenedBodyView } from '@ext/http/shared/send.types';
import { indexPages, searchPages } from './bodyPages';
import { ExplainedError } from './connectionErrors';
import { longestSecretBytes, readMaskedPart, type TextFile } from './maskedPart';
import type { ContentKind } from './contentKind';

/** What a reply brings along of its text. */
export const FIRST_PART_BYTES = 1024 * 1024;
const MAX_REPLIES = 100;
const MAX_TOTAL_BYTES = 2 * 1024 ** 3;

export type StoredBody = ContentKind & Pick<TextFile, 'size' | 'findSecrets' | 'longestSecret'>;

/** Formatted and filtered copies of one reply: two tabs can show it, each its own way. */
const MAX_VIEWS = 5;

/** In these, a byte alone does not tell whether a character starts there. Such a body is kept as UTF-8 too. */
const NEEDS_START = new Set([
  'big5',
  'euc-jp',
  'euc-kr',
  'gb18030',
  'gbk',
  'iso-2022-jp',
  'shift_jis'
]);

interface KeptBody extends StoredBody {
  /** What it is read from as text. */
  text: TextFile;
  /** Its text shown another way, by the id each is read under. */
  views: Map<string, { key: string; count?: number; text: TextFile }>;
}

/** For work on a file the user chose. `what` says what became of it, where nothing around the message does. */
async function saving<T>(work: Promise<T>, what = 'The file was not saved. '): Promise<T> {
  try {
    return await work;
  } catch (err) {
    throw new ExplainedError(what + writeProblemText(err), { cause: err });
  }
}

/** With its copy in UTF-8 and its views: they are files too. */
function sizeWithCopies({ size, charset, text, views }: KeptBody): number {
  let total = text.charset === charset ? size : size + text.size;
  for (const view of views.values()) total += view.text.size;
  return total;
}

export interface BodyWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** Bodies of replies, as files in a private folder or in memory. The oldest go when there are too many. */
export class BodyStore {
  private readonly bodies = new Map<string, KeptBody>();
  private readonly inMemory = new Map<string, Uint8Array[]>();

  constructor(
    private readonly folder: string,
    private readonly log: Pick<Logger, 'debug'>,
    /** Before a download gets its unfinished file, and once that is gone. */
    private readonly onPartialFile: (path: string, isDone: boolean) => void
  ) {}

  /** Each on its own: one file that something still has open must not leave the others behind. */
  private async remove(paths: Iterable<string>): Promise<void> {
    for (const path of new Set(paths)) {
      await bestEffort(rm(path, { force: true }), 'remove a file of a reply', this.log);
    }
  }

  private readonly pathOf = (replyId: string): string => join(this.folder, `${replyId}.body`);

  async create({ isInMemory = false } = {}): Promise<{ replyId: string; writer: BodyWriter }> {
    const replyId = randomUUID();
    if (isInMemory) {
      const chunks: Uint8Array[] = [];
      this.inMemory.set(replyId, chunks);
      const write = async (chunk: Uint8Array): Promise<void> => void chunks.push(chunk);
      return { replyId, writer: { write, close: async () => undefined } };
    }
    // Each time: it can have failed before, and does nothing when the folder is there.
    await mkdir(this.folder, { recursive: true, mode: 0o700 });
    const file: FileHandle = await open(this.pathOf(replyId), 'wx', 0o600);
    return {
      replyId,
      writer: {
        // `writeFile` on an open file writes on from where it is, and all of the chunk.
        write: chunk => file.writeFile(chunk),
        close: () => file.close()
      }
    };
  }

  /** A file the user chose. It gets its name only when the whole body is in it. */
  async createDownload(
    destination: string
  ): Promise<{ writer: BodyWriter; undo(): Promise<void> }> {
    const partial = `${destination}.${randomUUID().slice(0, 8)}.part`;
    this.onPartialFile(partial, false);
    const file = await saving(open(partial, 'wx')).catch((err: unknown) => {
      this.onPartialFile(partial, true);
      throw err;
    });
    let isOpen = true;
    const close = async (): Promise<void> => {
      if (!isOpen) return;
      isOpen = false;
      await file.close();
    };
    return {
      writer: {
        write: chunk => saving(file.writeFile(chunk)),
        close: async () => {
          await saving(close());
          await saving(rename(partial, destination));
          this.onPartialFile(partial, true);
        }
      },
      // What went wrong before this matters more than what goes wrong here.
      undo: async () => {
        await bestEffort(close, 'close a stopped download', this.log);
        await this.remove([partial]);
        this.onPartialFile(partial, true);
      }
    };
  }

  async keep(replyId: string, body: StoredBody): Promise<void> {
    const { size, charset, findSecrets, longestSecret } = body;
    const text: TextFile = {
      path: this.pathOf(replyId),
      size,
      charset,
      findSecrets,
      longestSecret
    };
    const kept: KeptBody = { ...body, text, views: new Map() };
    // Before the copy: if that fails, `discard` has to know the body.
    this.bodies.set(replyId, kept);
    if (body.isText && NEEDS_START.has(charset) && !this.inMemory.has(replyId)) {
      kept.text = await this.asUtf8(text);
    }
    let total = 0;
    for (const body of this.bodies.values()) total += sizeWithCopies(body);
    for (const [id, body] of [...this.bodies]) {
      if (id === replyId || (this.bodies.size <= MAX_REPLIES && total <= MAX_TOTAL_BYTES)) break;
      total -= sizeWithCopies(body);
      await this.discard([id]);
    }
  }

  private async asUtf8(text: TextFile): Promise<TextFile> {
    const path = `${text.path}.utf-8`;
    const decoder = new TextDecoder(text.charset);
    const encoder = new TextEncoder();
    let size = 0;
    try {
      await pipeline(
        createReadStream(text.path),
        async function* (chunks: AsyncIterable<Buffer>) {
          const encode = (decoded: string): Uint8Array => {
            const bytes = encoder.encode(decoded);
            size += bytes.length;
            return bytes;
          };
          for await (const chunk of chunks) yield encode(decoder.decode(chunk, { stream: true }));
          yield encode(decoder.decode());
        },
        createWriteStream(path, { mode: 0o600 })
      );
    } catch (err) {
      await this.remove([path]);
      throw err;
    }
    return { ...text, path, size, charset: 'utf-8' };
  }

  private find(replyId: string): KeptBody {
    const body = this.bodies.get(replyId);
    if (!body) throw new Error('This reply is no longer kept. Send the request again.');
    return body;
  }

  /** The text of a reply, or of one of the views opened on it. */
  private textOf(id: string): TextFile {
    for (const { views } of this.bodies.values()) {
      const view = views.get(id);
      if (view) return view.text;
    }
    const body = this.find(id);
    if (!body.isText) throw new Error('This reply is not text.');
    return body.text;
  }

  /** Shows a reply's text another way. It is made from the masked text, so nothing secret is in it. */
  async openView(replyId: string, view: HttpBodyView): Promise<HttpOpenedBodyView> {
    const key = JSON.stringify(view);
    for (const [viewId, opened] of this.find(replyId).views) {
      if (opened.key === key) return { ok: true, viewId, count: opened.count };
    }
    const { size } = this.textOf(replyId);
    if (size > MAX_FORMATTED_BYTES) return { ok: false, reason: 'too-large' };
    const { text } = await this.readText(replyId, 0, size);
    let shown: string | undefined;
    let count: number | undefined;
    if (view.kind === 'formatted') shown = formatBody(text, view.format);
    else {
      try {
        ({ text: shown, count } = filterJson(text, view.path));
      } catch (err) {
        if (err instanceof JsonPathError) {
          return { ok: false, reason: 'bad-filter', message: err.message };
        }
        throw err;
      }
    }
    if (shown === undefined) return { ok: false, reason: 'not-formattable' };

    const viewId = randomUUID();
    const path = this.pathOf(viewId);
    await writeFile(path, shown, { mode: 0o600 });
    const { views } = this.bodies.get(replyId) ?? {};
    if (!views) {
      await this.remove([path]);
      return { ok: false, reason: 'not-formattable' };
    }
    views.set(viewId, {
      key,
      count,
      text: {
        path,
        size: Buffer.byteLength(shown),
        charset: 'utf-8',
        findSecrets: plainText,
        longestSecret: 0
      }
    });
    for (const [id, { text: old }] of views) {
      if (views.size <= MAX_VIEWS) break;
      views.delete(id);
      await this.remove([old.path]);
    }
    return { ok: true, viewId, count };
  }

  /** Made from the masked text, like a view. */
  async readTable(replyId: string, path: string | undefined): Promise<HttpReplyTable> {
    const { size } = this.textOf(replyId);
    if (size > MAX_FORMATTED_BYTES) return { ok: false, reason: 'too-large' };
    const { text } = await this.readText(replyId, 0, size);
    return tableOf(text, path);
  }

  async readText(id: string, start: number, length: number): Promise<HttpBodyPart> {
    return readMaskedPart(this.textOf(id), start, length);
  }

  async index(id: string, from: number): Promise<BodyIndexStep> {
    return indexPages(this.textOf(id), from);
  }

  async search(id: string, from: number, query: string): Promise<BodySearchStep> {
    return searchPages(this.textOf(id), from, query);
  }

  /** A whole image. Nothing else is given as it is: `readText` masks text, and the user can save the rest. */
  async readBytes(replyId: string, maxBytes: number): Promise<Uint8Array> {
    const body = this.find(replyId);
    if (!body.isImage) throw new Error('This reply is not an image.');
    if (body.size > maxBytes) throw new Error('This reply is too large to show.');
    return this.readRaw(replyId);
  }

  async readRaw(replyId: string): Promise<Uint8Array> {
    this.find(replyId);
    return this.readWritten(replyId);
  }

  /** As `readRaw`, for a body `create` made that is not kept yet. */
  async readWritten(replyId: string): Promise<Uint8Array> {
    const chunks = this.inMemory.get(replyId);
    return chunks ? Buffer.concat(chunks) : readFile(this.pathOf(replyId));
  }

  /** The text with its secrets. */
  async readWholeText(replyId: string): Promise<string> {
    const { charset } = this.find(replyId);
    return new TextDecoder(charset).decode(await this.readRaw(replyId));
  }

  /** Hides more in a text that nobody was shown yet: what was read before is not taken back. */
  async hide(replyId: string, secrets: readonly SecretValue[]): Promise<HttpBodyPart> {
    const body = this.find(replyId);
    const { findSecrets, longestSecret } = body.text;
    const findMore = createSecretFinder(secrets);
    body.text = {
      ...body.text,
      findSecrets: text =>
        withSpans(text, [...findSecrets(text).secrets, ...findMore(text).secrets]),
      longestSecret: Math.max(longestSecret, longestSecretBytes(secrets))
    };
    return this.readText(replyId, 0, FIRST_PART_BYTES);
  }

  async copyTo(replyId: string, destination: string): Promise<void> {
    this.find(replyId);
    await saving(copyFile(this.pathOf(replyId), destination), '');
  }

  async discard(replyIds: readonly string[]): Promise<void> {
    for (const replyId of replyIds) {
      // Only ids handed out here become part of a path.
      const body = this.bodies.get(replyId);
      if (!body) continue;
      this.bodies.delete(replyId);
      if (this.inMemory.delete(replyId)) continue;
      const paths = [this.pathOf(replyId), body.text.path];
      for (const { text } of body.views.values()) paths.push(text.path);
      await this.remove(paths);
    }
  }

  /** Removes a body that was never kept. */
  async abandon(replyId: string, writer: BodyWriter): Promise<void> {
    await bestEffort(() => writer.close(), 'close a stopped reply', this.log);
    if (!this.inMemory.delete(replyId)) await this.remove([this.pathOf(replyId)]);
  }
}
