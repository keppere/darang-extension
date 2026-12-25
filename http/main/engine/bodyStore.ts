import { randomUUID } from 'node:crypto';
import { copyFile, mkdir, open, readFile, rm, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { SecretFinder } from '@ext/http/shared/secretFinder';
import type { HttpBodyPart } from '@ext/http/shared/send.types';
import { readMaskedPart } from './maskedPart';
import type { ContentKind } from './contentKind';

const MAX_REPLIES = 100;
const MAX_TOTAL_BYTES = 2 * 1024 ** 3;

export interface StoredBody extends ContentKind {
  size: number;
  findSecrets: SecretFinder;
  /** The longest a secret can be once it is encoded, in bytes. */
  longestSecret: number;
}

export interface BodyWriter {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

/** Bodies of replies, as files in a private folder or in memory. The oldest go when there are too many. */
export class BodyStore {
  private readonly bodies = new Map<string, StoredBody>();
  private readonly inMemory = new Map<string, Uint8Array[]>();

  constructor(private readonly folder: string) {}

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

  async keep(replyId: string, body: StoredBody): Promise<void> {
    this.bodies.set(replyId, body);
    let total = 0;
    for (const { size } of this.bodies.values()) total += size;
    for (const [id, { size }] of [...this.bodies]) {
      if (id === replyId || (this.bodies.size <= MAX_REPLIES && total <= MAX_TOTAL_BYTES)) break;
      total -= size;
      await this.discard([id]);
    }
  }

  private find(replyId: string): StoredBody {
    const body = this.bodies.get(replyId);
    if (!body) throw new Error('This reply is no longer kept. Send the request again.');
    return body;
  }

  async readText(replyId: string, start: number, length: number): Promise<HttpBodyPart> {
    const body = this.find(replyId);
    if (!body.isText) throw new Error('This reply is not text.');
    return readMaskedPart(this.pathOf(replyId), body, start, length);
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
    const chunks = this.inMemory.get(replyId);
    return chunks ? Buffer.concat(chunks) : readFile(this.pathOf(replyId));
  }

  async copyTo(replyId: string, destination: string): Promise<void> {
    this.find(replyId);
    await copyFile(this.pathOf(replyId), destination);
  }

  async discard(replyIds: readonly string[]): Promise<void> {
    for (const replyId of replyIds) {
      // Only ids handed out here become part of a path.
      if (!this.bodies.delete(replyId)) continue;
      if (!this.inMemory.delete(replyId)) await rm(this.pathOf(replyId), { force: true });
    }
  }

  /** Removes a body that was never kept. */
  async abandon(replyId: string, writer: BodyWriter): Promise<void> {
    try {
      await writer.close();
    } finally {
      if (!this.inMemory.delete(replyId)) await rm(this.pathOf(replyId), { force: true });
    }
  }
}
