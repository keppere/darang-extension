import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, rm, writeFile } from 'node:fs/promises';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { parseCollection } from '@ext/http/shared/collectionDocument';
import { findLiteralSecrets } from '@ext/http/shared/literalSecrets';
import { MAX_IMPORT_BYTES } from '@ext/http/shared/transfer/bounds';
import type {
  ExportCheck,
  ImportedContent,
  ImportPreview
} from '@ext/http/shared/transfer/import.types';
import { contentOf, previewOf, reservedNamesOf } from '@ext/http/shared/transfer/importDraft';
import { readImport, type ImportDraft } from '@ext/http/shared/transfer/importFormats';
import { exportNoteText } from '@ext/http/shared/transfer/importResult';
import { writeCollectionJson } from '@ext/http/shared/transfer/writeCollectionJson';
import type { DraftSecrets, ImportSource } from './protocol';

/** The window shows one import at a time. A window that was reloaded never says it let go of its last one. */
const MAX_DRAFTS = 4;
/** As many places as a person looks up from a list. */
const MAX_PLACES = 20;

async function textOf(source: ImportSource): Promise<string> {
  if (source.kind === 'text') return source.text;
  // Opening a pipe would otherwise wait for someone to write to it.
  const file = await open(source.path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    if (!(await file.stat()).isFile()) throw new Error('This is not a file that can be read.');
    const chunks: Buffer[] = [];
    let size = 0;
    // What it reads counts, not what the file said: a file can grow meanwhile.
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      const bytes = chunk as Buffer;
      size += bytes.length;
      if (size > MAX_IMPORT_BYTES) {
        throw new Error('The file is larger than the 20 MB import limit.');
      }
      chunks.push(bytes);
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    await file.close();
  }
}

function collectionIn(content: string): HttpCollection {
  const parsed = parseCollection(content);
  if (!parsed.ok) throw new Error('This collection cannot be read, so it cannot be exported.');
  return parsed.collection;
}

/** Reads and writes files beside the requests: large ones would hold up the window and the main process. */
export class TransferDesk {
  private readonly drafts = new Map<string, ImportDraft>();

  async read(importId: string, source: ImportSource): Promise<ImportPreview> {
    const result = readImport(await textOf(source));
    if (!result.ok) throw new Error(result.message);
    this.drafts.set(importId, result.draft);
    for (const id of this.drafts.keys()) {
      if (this.drafts.size <= MAX_DRAFTS) break;
      this.drafts.delete(id);
    }
    return previewOf(importId, result.draft);
  }

  private draft(importId: string): ImportDraft {
    const draft = this.drafts.get(importId);
    if (!draft) throw new Error('This import is no longer open. Choose the file again.');
    return draft;
  }

  secrets(importId: string): DraftSecrets {
    const draft = this.draft(importId);
    return {
      secrets: draft.secrets,
      reservedNames: reservedNamesOf(draft),
      environment: draft.kind === 'environment' ? draft.environment : undefined,
      servers: draft.kind === 'collection' ? draft.environments : []
    };
  }

  take(importId: string, names: readonly (readonly [string, string])[]): ImportedContent {
    return contentOf(this.draft(importId), new Map(names), randomUUID);
  }

  forget(importId: string): void {
    this.drafts.delete(importId);
  }

  check(content: string): ExportCheck {
    const collection = collectionIn(content);
    const nameOf = new Map(collection.items.map(({ id, name }) => [id, name]));
    const places = [...new Set(findLiteralSecrets(collection).map(({ itemId }) => itemId))].map(
      itemId =>
        itemId === undefined ? 'The sign-in of the collection' : (nameOf.get(itemId) ?? 'Untitled')
    );
    return {
      notes: writeCollectionJson(collection).notes.map(exportNoteText),
      literalSecrets: places.slice(0, MAX_PLACES),
      literalSecretCount: places.length
    };
  }

  async write(content: string, name: string, path: string): Promise<void> {
    const { json } = writeCollectionJson(collectionIn(content), name);
    // The old file stays whole until the new one is.
    const partial = `${path}.${randomUUID().slice(0, 8)}.part`;
    try {
      await writeFile(partial, json, { flag: 'wx' });
      await rename(partial, path);
    } catch (err) {
      await rm(partial, { force: true });
      throw err;
    }
  }
}
