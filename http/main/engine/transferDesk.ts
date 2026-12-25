import { randomUUID } from 'node:crypto';
import type { HttpCollection } from '@ext/http/shared/collection.types';
import { parseCollection } from '@ext/http/shared/collectionDocument';
import { placesOfSecrets } from '@ext/http/shared/transfer/exportedSecrets';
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
import { readWholeFile, writeWholeFile } from '../wholeFile';
import type { DraftSecrets, ImportSource } from './protocol';

/** The window shows one import at a time. A window that was reloaded never says it let go of its last one. */
const MAX_DRAFTS = 4;
/** As many places as a person looks up from a list. */
const MAX_PLACES = 20;

const textOf = async (source: ImportSource): Promise<string> =>
  source.kind === 'text'
    ? source.text
    : (await readWholeFile(source.path, MAX_IMPORT_BYTES, '20 MB import limit')).toString('utf8');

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
    const places = placesOfSecrets(collection);
    return {
      notes: writeCollectionJson(collection).notes.map(exportNoteText),
      literalSecrets: places.slice(0, MAX_PLACES),
      literalSecretCount: places.length
    };
  }

  async write(content: string, name: string, path: string): Promise<void> {
    const { json } = writeCollectionJson(collectionIn(content), name);
    await writeWholeFile(path, [json]);
  }
}
